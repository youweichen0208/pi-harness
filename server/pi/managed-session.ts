import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { assistantModel, isolateAssistant } from "./assistant.js";
import { bindTools, type HostBridge } from "./host-tools.js";
import { NativeTui, type TuiOptions } from "./tui.js";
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
	bridge?: HostBridge;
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
	private transition?: Promise<{ state: WorkerState; failure?: Error }>;
	private terminal?: NativeTui;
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
		this.options = { ...this.options, id, model };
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
	get available() { return !this.closing && !this.transition && !this.lease?.closing && !!this.child?.available; }

	private async start(pool: WorkerPool) {
		const { clientId, id, entry, cwd, dataDir, file, model } = this.options;
		const who = { clientId, sessionId: id, entryType: entry };
		this.lease ??= await pool.acquire(who, () => this.close());
		const root = piPath(join(dataDir, "pi"), dataDir);
		this.lock ??= acquireSessionOwnership(root, id);
		const { bridge } = this.options;
		const scoped = entry === "chat" ? undefined : isolateAssistant(dataDir, entry, clientId, id);
		const granted = bridge && bindTools(bridge);
		const operations = new Map<string, HostOperation>(entry === "chat" ? this.options.operations : undefined);
		const assistant = scoped && await assistantModel(model, bridge?.instructions ?? "");
		if (assistant) {
			const permitted = {
				wiki: ["wiki_list_documents", "wiki_read", "wiki_search", "wiki_write", "source_list", "source_read", "source_search"],
				ssh: ["remote_read", "remote_write", "remote_command"],
				playground: ["propose_playground_code"],
			};
			if (entry === "chat" || !granted?.tools.length || !assistant.boot.instructions ||
				granted.tools.some(tool => !permitted[entry].includes(tool.name))) throw Error("Invalid restricted tools");
			operations.set("model.auth", assistant.authorize);
		}
		if (granted) for (const [name, fn] of granted.operations) {
			if (operations.has(name)) throw Error("Duplicate host operation");
			operations.set(name, fn);
		}
		const identity: HostIdentity = {
			...who, runtimeId: this.runtimeId, workspace: cwd, allowedTools: new Set(operations.keys()), model,
		};
		const agentDir = scoped?.agentDir ?? piPath(getAgentDir(), dataDir);
		const dir = scoped?.dir ?? piPath(officialDirectory(cwd), dataDir);
		mkdirSync(agentDir, { recursive: true, mode: 0o700 });
		const env = scoped?.env ?? { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1" };
		this.calls++;
		try {
			const child: WorkerConnection = new WorkerConnection({
				identity, env, operations, cwd: scoped?.work,
				event: event => {
					if (event.type === "state") {
						this.idle = event.state.idle;
						this.updateLease();
					}
					this.options.onEvent(event);
				},
				exit: error => { if (child === this.child) this.release(error); },
			});
			this.child = child;
			this.lock.bind(child.pid!);
			const state = await this.child.request<WorkerState>({ kind: "start", boot: {
				id, cwd, entry, file, agentDir, dataDir, dir, model, runtimeId: this.runtimeId,
				assistant: assistant?.boot, hostTools: granted?.tools,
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
		this.lease?.setBusy(this.calls > 0 || !!this.transition || this.pinned || !this.idle);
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

	get tui() { return this.terminal; }

	handoff(options: TuiOptions) {
		const previous = this.child;
		if (!this.available || !previous || !this.idle || this.calls || this.pinned || this.options.entry !== "chat" || this.candidate)
			throw Error("Finish the active task or review before opening Pi TUI");
		this.transition = this.exchange(previous, options).finally(() => {
			this.transition = undefined;
			this.terminal = undefined;
			this.updateLease();
		});
		this.updateLease();
		return this.transition;
	}

	private async exchange(previous: WorkerConnection, options: TuiOptions) {
		const state = await previous.request<WorkerState>({ kind: "prepareTui" });
		const { id, cwd, dataDir, clientId } = this.options;
		if (!state.stamp || !state.idle || state.conflict || state.sessionId !== id || this.closing || !previous.available)
			throw Error("Conversation changed before Pi TUI could start");
		// Detach only the exit callback. Closing the old worker revokes its
		// host gate and waits for SDK disposal. Keep the lease and lock.
		this.child = undefined;
		const terminal = this.terminal = new NativeTui(options);
		await previous.close();
		if (this.closing) throw Error("Pi session closed");
		const operations = new Map([...this.options.operations ?? []].filter(([name]) => name.startsWith("job.")));
		const model = state.model ? { provider: state.model.provider, modelId: state.model.id, thinkingLevel: state.thinkingLevel } : undefined;
		let failure: Error | undefined;
		this.generation = randomUUID();
		try {
			await terminal.run({
				owner: { entryType: "chat", sessionId: id, clientId, workspace: cwd, runtimeId: this.generation, allowedTools: new Set(operations.keys()) },
				bind: pid => this.lock!.bind(pid), operations, model, file: state.file, expected: state.stamp, dataDir,
			});
		} catch (error) { failure = error as Error; }
		if (this.closing) throw Error("Pi session closed");
		this.generation = randomUUID();
		this.options = { ...this.options, file: state.file, model: undefined };
		try {
			const restored = await this.start(workers);
			return { state: restored, failure };
		} catch (error) {
			// A corrupted or externally deleted CLI file must never be replaced.
			await this.stopChild();
			this.release(error as Error);
			throw error;
		}
	}

	private async stopChild() { await this.child?.close(); }

	private release(error?: Error) {
		if (this.spent) return;
		this.spent = true;
		try {
			try { this.lock?.release(); }
			finally { this.candidate?.lock.release(); }
		}
		finally {
			this.lease?.release();
			if (this.child || this.transition) this.options.onExit(error);
		}
	}

	close() {
		return this.closing ??= this.drain();
	}

	private async drain() {
		try {
			this.terminal?.stop();
			await this.transition?.catch(() => {});
			await this.stopChild();
		}
		finally { this.release(); }
	}
}
