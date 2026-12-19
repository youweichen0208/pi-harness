import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { PiJob } from "../../protocol.js";
import type { HostCall } from "../runtime.js";
import { JobOutput } from "../job-output.js";

function completion() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { resolve, promise };
}

export const DEFAULT_JOB_TIMEOUT_MS = 60 * 60 * 1000;
export const MAX_JOB_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const MAX_JOBS = 8;
const MAX_COMMAND_CHARS = 32000;
const MAX_REMEMBERED_NOTES = 64;
const duration = (ms: number) => ms % 60000 === 0 ? `${ms / 60000} min` : ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`;

type End = Exclude<PiJob["status"], "running">;
type Live = { output: JobOutput; finish: (status: End, code?: number, note?: string) => Promise<void>; done: Promise<void> };

export class Background {
	private live = new Map<string, Live>();
	private notes = new Map<string, string>();
	private starting = 0;
	constructor(private dataDir: string, private host: HostCall, private save: (job: PiJob) => void) {}
	get running() { return this.live.size + this.starting; }
	/** Why a job was stopped when its status alone (interrupted) would be ambiguous. */
	note(id: string) { return this.notes.get(id); }
	private remember(id: string, note: string) {
		this.notes.set(id, note);
		for (const oldest of this.notes.keys()) {
			if (this.notes.size <= MAX_REMEMBERED_NOTES) break;
			this.notes.delete(oldest);
		}
	}

	async start(cwd: string, command: string, label?: string, signal?: AbortSignal, timeoutMs = DEFAULT_JOB_TIMEOUT_MS) {
		if (!command.trim()) throw Error("Background command must not be empty");
		if (command.length > MAX_COMMAND_CHARS) throw Error(`Background command is too long (max ${MAX_COMMAND_CHARS} characters)`);
		if (command.includes("\0")) throw Error("Background command must not contain NUL characters");
		if (this.running >= MAX_JOBS) throw Error(`At most ${MAX_JOBS} background commands can run at once; wait for one to finish or stop one with task_cancel`);
		const limitMs = Number.isFinite(timeoutMs) ? Math.max(1000, Math.min(MAX_JOB_TIMEOUT_MS, Math.trunc(timeoutMs))) : DEFAULT_JOB_TIMEOUT_MS;
		const id = randomUUID();
		const output = new JobOutput(this.dataDir, id);
		const child = spawn(process.execPath, [fileURLToPath(new URL("../job-runner.js", import.meta.url)), id], {
			cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
			// Keep the leader verifiable after a Worker crash. On Windows libuv
			// otherwise kills the leader on Worker exit, leaving descendants behind.
			stdio: ["ignore", "pipe", "pipe", "ipc"], detached: true, windowsHide: true,
		});
		const job = { id, label: (label?.trim() || command).slice(0, 240), type: "bash_task", status: "running" } satisfies PiJob;
		const started = Date.now();
		const ended = completion();
		const closed = completion();
		let admitted = false, finishing: Promise<void> | undefined;
		let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
		const finish = (status: End, exitCode?: number, note?: string) => finishing ??= (async () => {
			clearTimeout(deadlineTimer);
			deadlineTimer = undefined;
			if (note) this.remember(id, note);
			try {
				const outcome = await this.host("job.finish", { id, status });
				if (outcome === "interrupted" || outcome !== status) status = "interrupted";
				else await Promise.race([closed.promise, delay(3000, undefined, { ref: false })]);
			} catch { status = "interrupted"; }
			// Last line of the log, so a later task_output explains the stop even after a restart.
			if (note) { try { output.append(Buffer.from(`\n[${note}]\n`)); } catch { /* the log is best-effort here; close() below still reports real write failures */ } }
			try { output.close(); } catch { status = "failed"; }
			this.live.delete(id);
			try {
				this.save({ ...job, status, exitCode, durationMs: Date.now() - started, truncated: output.truncated });
			} finally { ended.resolve(); }
		})();
		const failure = () => { if (admitted) void finish("interrupted"); };
		child.on("error", failure);
		child.once("close", () => { closed.resolve(); failure(); });
		const append = (chunk: Buffer) => {
			try { output.append(chunk); }
			catch { void finish("failed"); }
		};
		for (const stream of [child.stdout!, child.stderr!]) stream.on("data", append).on("error", failure);
		child.once("message", message => {
			if (!admitted || !message || typeof message !== "object" || !("exitCode" in message) || typeof message.exitCode !== "number") return;
			void finish(message.exitCode === 0 ? "completed" : "failed", message.exitCode);
		});
		this.starting++;
		try {
			await this.host("job.register", { id, pid: child.pid });
			admitted = true;
			this.live.set(id, { output, finish, done: ended.promise });
			this.save(job);
			if (signal?.aborted || !child.connected) throw Error("Job launch interrupted");
			deadlineTimer = setTimeout(() => { void finish("interrupted", undefined, `Stopped: reached the ${duration(limitMs)} time limit`); }, limitMs);
			deadlineTimer.unref();
			child.send(command, error => { if (error) failure(); });
			return job;
		} catch (error) {
			clearTimeout(deadlineTimer);
			if (admitted) await finish("interrupted");
			else {
				if (child.connected) child.disconnect();
				output.close();
			}
			throw error;
		} finally { this.starting--; }
	}

	async shutdown() {
		await Promise.allSettled([...this.live.values()].map(job => job.finish("interrupted")));
	}

	async cancel(id: string) {
		const job = this.live.get(id);
		if (!job) throw Error("Job is not running");
		await job.finish("cancelled");
	}

	async wait(id: string, timeoutMs: number, signal?: AbortSignal) {
		const job = this.live.get(id);
		if (!job) return;
		const controller = new AbortController();
		const deadline = AbortSignal.any(signal ? [signal, controller.signal] : [controller.signal]);
		try { await Promise.race([job.done, delay(timeoutMs, undefined, { signal: deadline })]); }
		finally { controller.abort(); }
	}

	async output(id: string) {
		const job = this.live.get(id);
		if (job) return { text: job.output.text(), truncated: job.output.truncated };
		const text = await this.host("job.output", { id });
		if (typeof text !== "string") throw Error("Job output unavailable");
		return { text };
	}
}
