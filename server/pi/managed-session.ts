import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { WorkerConnection } from "./connection.js";
import { RebindHost, type EntryType, type HostIdentity, type HostOperation } from "./identity.js";
import type { PiEvent, Selection, WorkerAction, WorkerState } from "./ipc.js";
import { acquireSessionOwnership } from "./ownership.js";
import { WorkerPool, type WorkerLease } from "./pool.js";
import { fingerprint, officialDirectory, piPath } from "./session-file.js";

export interface ManagedOptions {
	clientId: string;
	id: string;
	cwd: string;
	dataDir: string;
	entry: EntryType;
	model?: Selection;
	file?: string;
	operations?: ReadonlyMap<string, HostOperation>;
	onEvent(event: PiEvent): void;
	onExit(error?: Error): void;
}

export const workers = new WorkerPool();

export class ManagedSession {
	private child?: WorkerConnection;
	private lease?: WorkerLease;
	private lock?: ReturnType<typeof acquireSessionOwnership>;
	private spent = false;
	private closing?: Promise<void>;
	private calls = 0;
	private idle = false;
	private pinned = false;
	private generation: string = randomUUID();
	private candidate?: { id: string; lock: ReturnType<typeof acquireSessionOwnership> };
	get runtimeId() { return this.generation; }

	lockCandidate(id: string) {
		if (!this.available || !this.pid || this.candidate) throw Error("Invalid Pi session transition");
		const lock = acquireSessionOwnership(join(this.options.dataDir, "pi"), id);
		try { lock.bind(this.pid); }
		catch (error) { lock.release(); throw error; }
		this.candidate = { id, lock };
	}

	transfer(id: string, runtimeId: string, model?: Selection) {
		if (!this.candidate || this.candidate.id !== id || !this.available) throw Error("Pi ownership changed");
		const previous = this.lock;
		this.lock = this.candidate.lock;
		this.candidate = undefined;
		this.generation = runtimeId;
		this.lease?.rebind(id);
		previous?.release();
		return new RebindHost(id, runtimeId, model);
	}

	private constructor(private options: ManagedOptions) {}

	static async open(options: ManagedOptions, pool = workers) {
		const session = new ManagedSession(options);
		try {
			const state = await session.start(pool);
			return { session, state };
		} catch (error) {
			await session.close();
			throw error;
		}
	}

	get pid() { return this.child?.pid; }
	get available() { return !this.closing && !this.lease?.closing && !!this.child?.available; }

	private async start(pool: WorkerPool) {
		const { clientId, id, entry, cwd, dataDir, file, model } = this.options;
		const who = { clientId, sessionId: id, entryType: entry };
		this.lease = await pool.acquire(who, () => this.close());
		const root = piPath(join(dataDir, "pi"), dataDir);
		this.lock = acquireSessionOwnership(root, id);
		const operations = this.options.operations ?? new Map<string, HostOperation>();
		const identity: HostIdentity = {
			...who, runtimeId: this.runtimeId, workspace: cwd, allowedTools: new Set(operations.keys()), model,
		};
		const agentDir = piPath(getAgentDir(), dataDir);
		const dir = piPath(officialDirectory(cwd), dataDir);
		mkdirSync(agentDir, { recursive: true, mode: 0o700 });
		const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1" };
		this.calls++;
		try {
			this.child = new WorkerConnection({
				identity, env, operations,
				event: event => {
					if (event.type === "state") {
						this.idle = event.state.idle;
						this.updateLease();
					}
					this.options.onEvent(event);
				},
				exit: error => this.release(error),
			});
			this.lock.bind(this.child.pid!);
			const state = await this.child.request<WorkerState>({ kind: "start", boot: {
				id, cwd, entry, file, agentDir, dataDir, dir, model, runtimeId: this.runtimeId,
				expected: file ? fingerprint(file) : undefined,
			} }, 45_000);
			if (state.sessionId !== id) throw Error("Unexpected Pi worker identity");
			this.idle = state.idle;
			return state;
		} finally { this.calls--; this.updateLease(); }
	}

	/** Keep approval, extension UI, in-flight jobs and TUI handoffs alive
	 * independently of the main model's agent_settled event. */
	pin(value: boolean) {
		this.pinned = value;
		this.updateLease();
	}

	private updateLease() {
		this.lease?.setBusy(this.calls > 0 || this.pinned || !this.idle);
	}

	async request<T = void>(action: WorkerAction): Promise<T> {
		if (!this.available || !this.child) throw Error("Pi worker is unavailable");
		this.calls++;
		this.updateLease();
		const idle = this.idle;
		if (action.kind === "prompt") this.idle = false;
		try {
			const result = await this.child.request<T>(action);
			// An idle snapshot emitted during extension initialization can
			// arrive between dispatch and preflight. A later "started" or
			// "queued" receipt is authoritative until the next worker state.
			if (action.kind === "prompt" && result !== "handled") this.idle = false;
			if (action.kind === "state") this.idle = (result as WorkerState).idle;
			return result;
		} catch (error) {
			if (action.kind === "prompt") this.idle = idle;
			throw error;
		} finally { this.calls--; this.updateLease(); }
	}

	private release(error?: Error) {
		if (this.spent) return;
		this.spent = true;
		try {
			try { this.lock?.release(); }
			finally { this.candidate?.lock.release(); }
		}
		finally {
			this.lease?.release();
			if (this.child) this.options.onExit(error);
		}
	}

	close() {
		return this.closing ??= this.drain();
	}

	private async drain() {
		try { await this.child?.close(); }
		finally { this.release(); }
	}
}
