import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { forgetJobOutput, readJobOutput } from "./job-output.js";
import { processIsAlive } from "../process-alive.js";
import { systemProcesses, type ProcessControl, type ProcessIdentity } from "./job-process.js";
import { isJobId } from "./extensions/task-state.js";
import type { HostIdentity, HostOperation } from "./identity.js";
import type { PiJob } from "../protocol.js";

type Row = ProcessIdentity & {
	jobId: string; workerRuntimeId: string; hostPid: number;
	clientId: string; sessionId: string; status: PiJob["status"];
};
type End = Exclude<Row["status"], "running">;

/** Only registered job leaders can ever be terminated. A pid from the Web,
 * a persisted session or even a Worker is insufficient authority to kill. */
export class JobRegistry {
	private readonly graceMs: number;
	constructor(private db: DatabaseSync, private processes: ProcessControl = systemProcesses, options?: { graceMs?: number }) {
		this.graceMs = options?.graceMs ?? 3000;
		db.exec("CREATE TABLE IF NOT EXISTS jobs (" +
			"jobId TEXT PRIMARY KEY, workerRuntimeId TEXT NOT NULL, clientId TEXT NOT NULL, sessionId TEXT NOT NULL, " +
			"hostPid INTEGER NOT NULL, pid INTEGER NOT NULL, pgid INTEGER NOT NULL, startTime TEXT NOT NULL, " +
			"bootId TEXT NOT NULL, status TEXT NOT NULL);" +
			"CREATE INDEX IF NOT EXISTS active_jobs ON jobs(status, workerRuntimeId)");
	}

	private get(id: string) {
		return this.db.prepare("SELECT * FROM jobs WHERE jobId = ?").get(id) as Row | undefined;
	}

	owns(clientId: string, sessionId: string, id: string) {
		const row = isJobId(id) && this.get(id);
		return !!row && row.clientId === clientId && row.sessionId === sessionId;
	}

	forget(dataDir: string, clientId: string, sessionId: string) {
		const rows = this.db.prepare("SELECT jobId FROM jobs WHERE clientId=? AND sessionId=? AND status<>'running'").all(clientId, sessionId);
		for (const { jobId } of rows) {
			if (!isJobId(jobId)) continue;
			try {
				forgetJobOutput(dataDir, jobId);
				this.db.prepare("DELETE FROM jobs WHERE jobId=? AND clientId=? AND sessionId=? AND status<>'running'").run(jobId, clientId, sessionId);
			} catch { console.warn("Could not remove output for Pi job", jobId); }
		}
	}

	private verifiedPid(row: Row): number {
		if (!row.bootId || row.bootId !== this.processes.boot()) throw Error("boot changed or unavailable");
		const live = this.processes.inspect(row.pid, row.jobId);
		if (!live?.startTime || live.startTime !== row.startTime || live.pid !== row.pid ||
			live.pgid !== row.pgid || row.pid !== row.pgid || !Number.isSafeInteger(row.pid) || row.pid <= 1) {
			throw Error("process identity unavailable or changed");
		}
		return live.pid;
	}

	private stop(row: Row, status: End): End {
		try {
			const pid = this.verifiedPid(row);
			this.processes.terminate(pid);
		} catch {
			status = "interrupted";
			console.warn("Could not verify or terminate Pi job, marking interrupted", row.jobId);
		}
		this.db.prepare("UPDATE jobs SET status=? WHERE jobId=? AND status='running'").run(status, row.jobId);
		return status;
	}

	private async stopGraceful(row: Row, status: End): Promise<End> {
		try {
			const pid = this.verifiedPid(row);
			let signalled = true;
			try { this.processes.terminateGraceful!(pid); }
			catch (err) {
				// An undelivered signal (e.g. Windows taskkill without /F refusing a windowless
				// process) leaves nothing to wait for. The identity checks below still decide
				// between a verified forced kill and no kill at all.
				if ((err as NodeJS.ErrnoException)?.code !== "ESRCH") signalled = false;
			}
			const deadline = Date.now() + (signalled ? this.graceMs : 0);
			let stillRunning = false, leaderGone = false;
			while (true) {
				let live: Omit<ProcessIdentity, "bootId"> | undefined;
				try { live = this.processes.inspect(row.pid, row.jobId); }
				catch { live = undefined; }
				if (!live) { stillRunning = false; leaderGone = true; break; }
				if (live.startTime !== row.startTime || live.pid !== row.pid || live.pgid !== row.pgid) {
					// PID was reused during the grace window: fail safe and never kill the new process.
					status = "interrupted";
					stillRunning = false;
					break;
				}
				stillRunning = true;
				const remaining = deadline - Date.now();
				if (remaining <= 0) break;
				await delay(Math.min(40, remaining), undefined, { ref: false });
			}
			if (stillRunning) {
				const rechecked = this.verifiedPid(row);
				this.processes.terminate(rechecked);
			} else if (leaderGone) await this.sweepGroup(row, deadline);
		} catch {
			status = "interrupted";
			console.warn("Could not verify or gracefully terminate Pi job, marking interrupted", row.jobId);
		}
		this.db.prepare("UPDATE jobs SET status=? WHERE jobId=? AND status='running'").run(status, row.jobId);
		return status;
	}

	/** The runner leaves as soon as its shell does, but a descendant that
	 * ignores SIGTERM keeps the group alive with no leader left to verify. A
	 * group id cannot be reused while any member exists, so the group is only
	 * watched until the first poll that finds it empty and is never signalled
	 * after that. Platforms that cannot address a leaderless group skip this. */
	private async sweepGroup(row: Row, deadline: number) {
		const groupAlive = this.processes.groupAlive?.bind(this.processes);
		if (!groupAlive) return;
		while (groupAlive(row.pgid)) {
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				try { this.processes.terminate(row.pgid); }
				catch (err) {
					if ((err as NodeJS.ErrnoException)?.code !== "ESRCH") throw err;
				}
				return;
			}
			await delay(Math.min(40, remaining), undefined, { ref: false });
		}
	}

	/** The startup scan must leave other live workbenches sharing the data
	 * directory alone. Worker exits always target one runtime immediately. */
	recover(runtimeId?: string) {
		const rows = runtimeId
			? this.db.prepare("SELECT * FROM jobs WHERE status='running' AND workerRuntimeId=?").all(runtimeId)
			: this.db.prepare("SELECT * FROM jobs WHERE status='running'").all();
		for (const row of rows as unknown as Row[]) {
			if (!runtimeId && row.hostPid !== process.pid && processIsAlive(row.hostPid)) {
				try { if (row.bootId === this.processes.boot()) continue; } catch { /* fail closed below */ }
			}
			this.stop(row, "interrupted");
		}
	}

	operations(current: (who: HostIdentity) => boolean, dataDir: string) {
		const verify = (who: HostIdentity, args: unknown) => {
			if (!current(who) || who.entryType !== "chat" || !args || typeof args !== "object" || !("id" in args) || !isJobId(args.id))
				throw Error("Invalid job owner");
			return args.id;
		};
		return new Map<string, HostOperation>([
			["job.register", (args, who) => {
				const id = verify(who, args), { pid } = args as { pid: number };
				if (!Number.isSafeInteger(pid) || pid <= 1 || this.get(id)) throw Error("Invalid job leader");
				const boot = this.processes.boot();
				const live = this.processes.inspect(pid, id);
				if (!boot || !live?.startTime || live.pid !== pid || live.pgid !== pid) throw Error("Cannot verify job identity");
				this.db.prepare("INSERT INTO jobs (jobId,workerRuntimeId,clientId,sessionId,hostPid,pid,pgid,startTime,bootId,status) " +
					"VALUES(?,?,?,?,?,?,?,?,?,'running')").run(id, who.runtimeId, who.clientId, who.sessionId, process.pid, pid, pid, live.startTime, boot);
			}],
			["job.output", (args, who) => {
				const id = verify(who, args);
				if (!this.owns(who.clientId, who.sessionId, id)) throw Error("Job not found");
				return readJobOutput(dataDir, id, true).toString("utf8");
			}],
			["job.finish", (args, who) => {
				const id = verify(who, args), row = this.get(id), { status } = args as { status: End };
				if (!row || row.status !== "running" || row.clientId !== who.clientId || row.sessionId !== who.sessionId ||
					row.workerRuntimeId !== who.runtimeId || !["completed", "failed", "cancelled", "interrupted"].includes(status))
					throw Error("Job unavailable");
				if ((status === "cancelled" || status === "interrupted") && this.processes.terminateGraceful) {
					return this.stopGraceful(row, status);
				}
				return this.stop(row, status);
			}],
		]);
	}
}
