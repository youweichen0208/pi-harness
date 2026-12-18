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

type End = Exclude<PiJob["status"], "running">;
type Live = { output: JobOutput; finish: (status: End, code?: number) => Promise<void>; done: Promise<void> };

export class Background {
	private live = new Map<string, Live>();
	private starting = 0;
	constructor(private dataDir: string, private host: HostCall, private save: (job: PiJob) => void) {}
	get running() { return this.live.size + this.starting; }

	async start(cwd: string, command: string, label?: string, signal?: AbortSignal) {
		if (this.running >= 8 || !command.trim() || command.length > 32000 || command.includes("\0")) throw Error("Cannot start background command");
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
		const finish = (status: End, exitCode?: number) => finishing ??= (async () => {
			try {
				const outcome = await this.host("job.finish", { id, status });
				if (outcome === "interrupted" || outcome !== status) status = "interrupted";
				else await Promise.race([closed.promise, delay(3000, undefined, { ref: false })]);
			} catch { status = "interrupted"; }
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
			child.send(command, error => { if (error) failure(); });
			return job;
		} catch (error) {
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
