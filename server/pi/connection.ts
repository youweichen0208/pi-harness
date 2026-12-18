import { fork, type ChildProcess } from "node:child_process";
import { HostGate, type HostIdentity, type HostOperation } from "./identity.js";
import { describeError, type PiEvent, type ToChild, type ToHost, type WorkerAction } from "./ipc.js";

export class RequestRejected extends Error {}

interface Pending {
	resolve(value: unknown): void;
	reject(error: Error): void;
	timer?: NodeJS.Timeout;
}

export interface ConnectionOptions {
	cwd?: string;
	identity: HostIdentity;
	operations: ReadonlyMap<string, HostOperation>;
	env: NodeJS.ProcessEnv;
	event(event: PiEvent): void;
	exit(error?: Error): void;
}

export function nodeEnvironment(env: NodeJS.ProcessEnv) {
	return { ...env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) };
}

/** A private fork channel is the only path for host operations. Third party
 * extension stdout/stderr must never be decoded as protocol messages. */
export class WorkerConnection {
	private child: ChildProcess;
	private gate: HostGate;
	private pending = new Map<number, Pending>();
	private sequence = 0;
	private closed = false;
	private closing?: Promise<void>;
	private ended: Promise<void>;
	private error?: Error;
	private crashMessage?: string;
	private stderrTail = "";
	private stderrEnded = false;

	constructor(private options: ConnectionOptions) {
		this.gate = new HostGate(options.identity, options.operations);
		this.child = fork(new URL("./worker.js", import.meta.url), [], {
			cwd: options.cwd ?? options.identity.workspace, execPath: process.execPath, execArgv: [],
			...(process.platform === "win32" && { windowsHide: true }),
			env: nodeEnvironment(options.env), stdio: ["ignore", "ignore", "pipe", "ipc"],
			serialization: "advanced",
		});
		const stderr = this.child.stderr;
		if (stderr) {
			stderr.setEncoding("utf8");
			stderr.on("data", (chunk: string) => {
				this.stderrTail = (this.stderrTail + chunk).slice(-16_384);
			});
			stderr.once("end", () => { this.stderrEnded = true; });
			stderr.once("close", () => { this.stderrEnded = true; });
		} else {
			this.stderrEnded = true;
		}
		this.ended = new Promise<void>(resolve => {
			let settled = false;
			const finish = (reason: string) => {
				if (this.closed) return;
				this.closed = true;
				this.gate.revoke();
				const detail = this.crashMessage || this.stderrTail.trim();
				const message = !this.closing && detail ? `${reason}: ${describeError(detail)}` : reason;
				const failure = this.error ?? Error(message);
				if (!this.closing && detail) console.error(`[pi-worker] ${message}`);
				for (const { timer, reject } of this.pending.values()) {
					clearTimeout(timer);
					reject(failure);
				}
				this.pending.clear();
				resolve();
				options.exit(this.closing ? undefined : failure);
			};
			const finalizeExit = (reason: string) => {
				if (settled) return;
				settled = true;
				if (this.closing || this.crashMessage || this.stderrEnded) {
					finish(reason);
					return;
				}
				const timer = setTimeout(() => finish(reason), 75);
				timer.unref();
				this.child.once("close", () => { clearTimeout(timer); finish(reason); });
			};
			this.child.once("exit", (code, signal) => finalizeExit("Pi worker exited (" + (signal ?? code) + ")"));
			this.child.on("error", error => {
				this.error = error;
				if (!this.child.pid) finish("Unable to start Pi worker");
			});
		});
		this.child.on("message", (packet: ToHost) => {
			if (this.closed || !packet || typeof packet !== "object") return;
			if (packet.type === "crash" && typeof packet.message === "string") {
				this.crashMessage = describeError(packet.message);
				return;
			}
			if (packet.type === "event" && !this.closing) options.event(packet.event);
			if (packet.type === "host") {
				void this.gate.dispatch(packet).then(
					result => this.send({ type: "reply", id: packet.id, ok: true, result }),
					error => this.send({ type: "reply", id: packet.id, ok: false, error: describeError(error) }),
				);
			}
			if (packet.type === "result") {
				const wait = this.pending.get(packet.id);
				if (!wait) return;
				this.pending.delete(packet.id);
				clearTimeout(wait.timer);
				if (packet.ok) wait.resolve(packet.result);
				else wait.reject(new RequestRejected(packet.error));
			}
		});
	}

	get pid() { return this.child.pid; }
	get available() { return !this.closed && !this.closing && this.child.connected; }

	private send(packet: ToChild, fail?: (error: Error) => void) {
		try {
			if (!this.child.connected) throw Error("Pi worker disconnected");
			this.child.send(packet, error => { if (error) fail?.(error); });
		} catch (error) { fail?.(error as Error); }
	}

	request<T = void>(action: WorkerAction, timeoutMs?: number): Promise<T> {
		if (!this.available && action.kind !== "close") return Promise.reject(Error("Pi worker is closing"));
		return new Promise<T>((resolve, reject) => {
			const id = ++this.sequence;
			const fail = (error: Error) => {
				const current = this.pending.get(id);
				if (!current) return;
				this.pending.delete(id);
				clearTimeout(current.timer);
				reject(error);
			};
			const timer = timeoutMs ? setTimeout(() => fail(Error("Pi worker timeout (" + action.kind + ")")), timeoutMs) : undefined;
			this.pending.set(id, { resolve: value => resolve(value as T), reject, timer });
			this.send({ type: "action", id, action }, fail);
		});
	}

	close() {
		if (this.closed) return this.ended;
		return this.closing ??= this.drain();
	}

	private async drain() {
		this.gate.revoke();
		// A graceful exit awaits SDK disposal, including pending OAuth writes.
		// Escalate only if the worker itself can no longer respond.
		const kill = setTimeout(() => { if (!this.closed) this.child.kill("SIGKILL"); }, 30_000);
		try {
			await this.request({ kind: "close" }).catch(() => {});
			await this.ended;
		} finally { clearTimeout(kill); }
	}
}
