import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getAgentDir, SessionManager, VERSION } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { projectRootKey } from "../terminal-registry.js";
import type { ModelAccount, OmpActivity, ServerMessage, SlashCommandInfo, UiMessage, UiState } from "../protocol.js";
import type { ChatIdentity } from "./catalog.js";
import { savedTasks } from "./extensions/task-state.js";
import type { JobRegistry } from "./job-registry.js";
import { childHistory, savedAgents } from "./extensions/agent-history.js";
import { PlanHost, type PlanBindings } from "./plan-host.js";
import { RequestRejected } from "./connection.js";
import { describeError, type PiEvent, type WorkerAction, type WorkerState } from "./ipc.js";
import { ManagedSession } from "./managed-session.js";
import { loadModels } from "./models.js";
import { acquireSessionOwnership } from "./ownership.js";
import { transcript } from "./presentation.js";
import { fingerprint, officialDirectory, piPath, readSession, sameFingerprint, saveBranch, watchSession } from "./session-file.js";
import { messageText } from "./session-preview.js";
import { readTree } from "./tree.js";

type Emit = (message: ServerMessage) => void;
export const initialActivity = (): OmpActivity => ({ events: [], todos: [], agents: [], questions: [], pending: false, compacting: false, retrying: false });

const builtins: SlashCommandInfo[] = ["tree", "fork", "compact", "export", "reload", "queue"].map(name => ({
	name, source: "builtin", route: "workbench",
}));

export class PiChat {
	readonly state: UiState;
	readonly plans: PlanHost;
	get selected() { return this.active() && !this.closed; }

	replaceSession(next: ChatIdentity, runtimeId: string) {
		this.epoch++;
		this.identity = next;
		this.dialogs.clear();
		this.surfaces.clear();
		this.stamp = undefined;
		Object.assign(this.state, { conversationId: next.id, sessionId: next.id, sessionFile: next.file, messages: [],
			plan: undefined, activity: initialActivity(), tree: undefined, errorMessage: undefined, activeTools: [], isStreaming: true });
		Object.assign(this.state.runtime!, { runtimeId, interrupted: false });
	}

	get background() { return this.state.activity?.jobs?.some(job => job.status === "running") ?? false; }

	private showTasks(tasks: ReturnType<typeof savedTasks>) {
		const { id: conversationId, owner: clientId } = this.identity;
		this.state.activity!.todos = tasks.todos;
		this.state.activity!.jobs = tasks.jobs.slice(0, 256).map(job => {
			const query = new URLSearchParams({ conversationId, clientId, jobId: job.id });
			return { ...job, outputUrl: "/api/job-output?" + query };
		});
	}

	private pin() {
		this.worker?.pin(this.background || this.conflict || !!this.dialogs.size || !!this.state.plan?.review || !!this.state.plan?.panel || !!this.state.activity?.pending);
	}
	models: Awaited<ReturnType<typeof loadModels>>["models"] = [];
	accounts: ModelAccount[] = [];
	commands = builtins;
	private worker?: ManagedSession;
	private opening?: Promise<void>;
	private viewing?: Promise<void>;
	private closed = false;
	private epoch = 0;
	private seq = 0;
	private admissions = 0;
	private unwatch?: () => void;
	private conflict = false;
	private stamp?: WorkerState["stamp"];
	private surfaces = new Map<string, import("./extension-ui.js").UiFrame>();
	private dialogs = new Set<string>();

	replay(sink: Emit) {
		sink({ type: "extension_ui_reset", conversationId: this.identity.id });
		for (const frame of this.surfaces.values()) sink(frame);
	}

	async answer(id: string, response: unknown) {
		if (this.dialogs.has(id) && this.worker?.available) await this.worker.request({ kind: "dialog", id, response });
	}

	private ui(frame: import("./extension-ui.js").UiFrame) {
		if (frame.conversationId !== this.identity.id) return;
		if (frame.type === "dialog") {
			this.dialogs.add(frame.id);
			this.surfaces.set(frame.id, frame);
		} else if (frame.type === "dialog_closed") {
			this.dialogs.delete(frame.id);
			this.surfaces.delete(frame.id);
		} else if (frame.type === "extension_ui_reset") {
			this.dialogs.clear();
			this.surfaces.clear();
		} else if (frame.type !== "notice" && frame.type !== "extension_editor") this.surfaces.set(frame.type, frame);
		this.pin();
		if (this.active() || frame.type === "notice") this.emit(frame);
	}

	constructor(public identity: ChatIdentity, private dataDir: string, private emit: Emit,
		private update: (save?: boolean, checkpoint?: boolean) => void, private active: () => boolean, plans: PlanBindings, private jobs: JobRegistry) {
		this.plans = new PlanHost(this, () => this.worker, plans);
		const { id, cwd, owner } = identity;
		this.state = {
			clientId: owner, cwd, workspaceId: projectRootKey(cwd) ?? cwd, conversationId: id, sessionId: id,
			sessionFile: identity.file, wiki: !!identity.wiki,
			runtime: { version: VERSION, profile: piPath(getAgentDir(), dataDir), ready: false, interrupted: identity.interrupted },
			activity: initialActivity(),
			rev: 0, version: 0, cwdEvents: [], messages: [], streamingMessage: null, isStreaming: false,
			model: null, thinkingLevel: "off", availableThinkingLevels: [], queue: { steering: [], followUp: [] }, tools: [],
			stats: { totalMessages: 0, cost: 0, tokens: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 }, contextUsage: { tokens: null, contextWindow: 0, percent: null } },
		};
	}

	get running() { return this.admissions > 0 || this.state.isStreaming; }
	get busy() { return this.running || this.background || this.plans.busy || !!this.state.plan?.review && !!this.worker || !!this.opening || this.conflict || this.dialogs.size > 0; }
	get initializing() { return this.opening ?? this.viewing; }
	get isOpen() { return !!this.worker?.available; }
	get reusableBlank() { return !this.identity.wiki && !this.busy && !this.identity.count && !this.identity.file; }

	checkpoint() {
		const epoch = this.epoch;
		return () => {
			if (epoch !== this.epoch || this.closed) throw Error("Conversation changed");
		};
	}

	reader() {
		const { cwd, id, file } = this.identity;
		return file ? readSession(file, cwd, id) : SessionManager.inMemory(cwd, { id });
	}

	private display(messages: UiMessage[]) {
		for (const m of messages) {
			if (m.role === "toolResult" && m.toolCallId && m.content.some(b => b.type === "text" && b.truncated)) {
				m.toolOutputUrl = "/api/tool-output?" + new URLSearchParams({ clientId: this.identity.owner, conversationId: this.identity.id, toolCallId: m.toolCallId, resultId: m.id });
			}
		}
		// Preserve the prefix identity for the workbench's incremental snapshots.
		// A label change, branch replacement or compaction forces a full snapshot.
		const previous = this.state.messages;
		if (previous.length <= messages.length && previous.every((item, i) => isDeepStrictEqual(item, messages[i]))) {
			messages.splice(0, previous.length, ...previous);
		}
		this.state.messages = messages;
		this.identity.count = messages.length;
		const first = messages.find(m => m.role === "user");
		this.identity.title ||= (first?.questionText ?? messageText(first))?.trim().split("\n")[0].slice(0, 100);
	}

	private topology(session: SessionManager) {
		const tree = readTree(session, "all");
		const children = new Map<unknown, number>();
		for (const entry of tree.byId.values()) children.set(entry.parentId, (children.get(entry.parentId) ?? 0) + 1);
		this.state.tree = { revision: tree.revision, leafId: tree.leafId, rootCount: children.get(null) ?? 0,
			branchPoints: [...children.values()].filter(n => n > 1).length, filterMode: "default", skipSummaryPrompt: false,
			externallyModified: this.conflict, verifying: false, busy: this.state.isStreaming };
	}

	async refreshModels(refresh = false) {
		const catalog = await loadModels(this.identity.cwd, this.identity.model, refresh);
		this.models = catalog.models;
		this.accounts = catalog.accounts;
		if (!this.worker) {
			this.state.model = catalog.model ?? null;
			this.state.availableThinkingLevels = catalog.model?.thinking ?? [];
			this.state.thinkingLevel = catalog.level ?? "off";
		}
		this.state.runtime!.needsModel = !this.state.model;
	}

	/** Read-only selection, including sessions owned by the external CLI. */
	view(): Promise<void> {
		if (this.worker) return Promise.resolve();
		return this.viewing ??= this.read().finally(() => { this.viewing = undefined; });
	}

	private async read() {
		const file = this.identity.file;
		const stamp = file ? fingerprint(file) : undefined;
		const source = this.reader();
		const context = source.buildSessionContext();
		if (context.model) this.identity.model = { ...context.model, thinkingLevel: context.thinkingLevel };
		this.identity.title = source.getSessionName() || this.identity.title;
		this.display(transcript(source));
		this.topology(source);
		await this.refreshModels();
		this.plans.cold();
		this.state.activity!.agents = savedAgents(source.getBranch());
		this.showTasks(savedTasks(source.getBranch()));
		if (this.closed || this.worker) return;
		Object.assign(this.state.runtime!, { ready: true, readOnly: true, runtimeId: undefined });
		this.stamp = stamp;
		this.observeFile();
	}

	/** A tab can outlive its worker. Keep observing the file until the next
	 * open, even across a temporarily absent or incomplete external write. */
	private observeFile() {
		this.unwatch?.();
		const file = this.identity.file;
		if (!file || this.closed || this.worker) return;
		const changed = () => {
			if (this.closed || this.worker || this.opening || this.viewing) return;
			try { if (this.stamp && sameFingerprint(this.stamp, fingerprint(file))) return; }
			catch { /* Report through the normal read path. */ }
			void this.view().then(() => this.notifyReload(), error => this.fail(error));
		};
		this.unwatch = watchSession(file, changed);
		queueMicrotask(changed); // close the gap between the last worker snapshot and fs.watch
	}

	private notifyReload() {
		this.emit({ type: "notice", level: "info", conversationId: this.identity.id, text: "Reloaded changes made outside the workbench." });
		this.update(true, true);
	}

	open() {
		if (this.closed) return Promise.reject(Error("Conversation closed"));
		if (this.opening) return this.opening;
		if (this.worker?.available) return Promise.resolve();
		return this.opening = this.start().finally(() => { this.opening = undefined; });
	}

	private async start() {
		const check = this.checkpoint();
		await this.viewing;
		await this.worker?.close();
		check();
		this.unwatch?.();
		const started = performance.now();
		const { id, cwd, file, owner, model } = this.identity;
		const { session, state } = await ManagedSession.open({
			id, cwd, file, clientId: owner, dataDir: this.dataDir, entry: this.identity.wiki ? "wiki" : "chat",
			model: file ? undefined : model, operations: this.identity.wiki ? undefined : new Map([
				...this.plans.operations,
				...this.jobs.operations(who => who.sessionId === this.identity.id && who.runtimeId === this.worker?.runtimeId &&
					who.clientId === this.identity.owner && who.workspace === this.identity.cwd, this.dataDir),
			]),
			onEvent: event => this.event(event), onExit: error => this.exited(error),
		});
		if (this.closed) { await session.close(); throw Error("Conversation closed"); }
		this.worker = session;
		this.pin();
		Object.assign(this.state.runtime!, { runtimeId: session.runtimeId, ready: true, readOnly: false, startupMs: Math.round(performance.now() - started) });
		this.sync(state);
	}

	private fail(error: unknown) {
		this.state.errorMessage = describeError(error);
		this.emit({ type: "notice", conversationId: this.identity.id, level: "error", text: this.state.errorMessage });
		this.update();
	}

	private exited(error?: Error) {
		if (this.worker) this.jobs.recover(this.worker.runtimeId);
		this.worker = undefined;
		this.ui({ type: "extension_ui_reset", conversationId: this.identity.id });
		if (this.closed) return;
		const runtime = this.state.runtime!;
		runtime.runtimeId = undefined;
		runtime.readOnly = true;
		try { this.plans.cold(); } catch { this.state.plan = undefined; }
		runtime.bashRunning = false;
		this.state.activeTools = [];
		this.state.activity!.pending = false;
		this.state.activity!.jobs = this.state.activity!.jobs?.map(j => j.status === "running" ? { ...j, status: "interrupted" } : j);
		this.state.activity!.agents = this.state.activity!.agents.map(a => a.status === "running" ? { ...a, status: "interrupted" } : a);
		this.state.queue = { steering: [], followUp: [] };
		this.state.streamingMessage = null;
		this.state.isStreaming = false;
		if (error) {
			runtime.interrupted = this.identity.interrupted = true;
			this.fail(error);
		}
		this.identity.activeRun = false;
		this.conflict = runtime.conflict = false;
		this.observeFile();
		this.update(true, true);
	}

	private event(event: PiEvent) {
		if (this.closed) return;
		const conversationId = this.identity.id;
		switch (event.type) {
			case "ui": this.ui(event.frame); break;
			case "agent_settled": {
				const events = this.state.activity!.events;
				events.push({ name: "agent_settled", at: Math.max(Date.now(), (events.at(-1)?.at ?? 0) + 1) });
				if (events.length > 128) events.shift();
				break;
			}
			case "state": this.sync(event.state); break;
			case "delta": {
				const live = this.state.streamingMessage;
				if (!live || live.id !== event.messageId) return;
				const block = live.content[event.delta.contentIndex];
				if (block?.type === "text") block.text += event.delta.delta;
				else if (block?.type === "thinking") {
					block.thinking += event.delta.delta;
					block.displaySummary = block.thinking;
				}
				if (this.active()) this.emit({ type: "message_delta", conversationId, seq: ++this.seq,
					messageId: event.messageId, assistantMessageEvent: event.delta, usage: null });
				break;
			}
			case "tool_status": this.emit({ ...event, conversationId }); break;
			case "tool_delta":
				if (this.active()) this.emit({ ...event, conversationId, seq: ++this.seq });
				break;
			case "external_change":
				if (!event.busy) {
					void this.reload().then(() => this.notifyReload(), error => this.fail(error));
				} else {
					this.conflict = this.state.runtime!.conflict = true;
					if (this.state.tree) this.state.tree.externallyModified = true;
					this.worker?.pin(true);
					this.emit({ type: "notice", conversationId, level: "warning", text: "The CLI changed this conversation. Reload or save a separate branch." });
					this.update(true, true);
				}
				break;
			case "error": this.fail(event.message); break;
			case "notice": this.emit({ type: "notice", conversationId, level: "info", text: event.message }); break;
		}
	}

	private sync(data: WorkerState) {
		const { state, identity } = this;
		if (identity.id !== data.sessionId) throw Error("Unexpected Pi session");
		if (data.stamp) { this.stamp = data.stamp; identity.file = state.sessionFile = data.file; }
		if (data.name) identity.title = data.name;
		if (data.commands) this.commands = [...data.commands, ...builtins.filter(b => !data.commands?.some(c => c.name === b.name))];
		if (data.model) identity.model = { provider: data.model.provider, modelId: data.model.id, thinkingLevel: data.thinkingLevel };
		const changed = !!data.messages || identity.activeRun !== !data.idle;
		identity.activeRun = !data.idle;
		for (const key of ["isStreaming", "model", "stats", "thinkingLevel", "availableThinkingLevels", "tools", "runSettings",
			"queue", "streamingMessage", "activeTools"] as const) Object.assign(state, { [key]: data[key] });
		this.plans.view(data.plan);
		Object.assign(state.runtime!, { bashRunning: data.bashRunning, needsModel: !data.model });
		this.showTasks(data.tasks);
		Object.assign(state.activity!, data.children, {
			pending: data.children.agents.some(a => a.status === "running"),
			stream: { subagents: "events", messageUpdates: "delta", omitted: [] },
			compacting: data.isCompacting, retrying: data.isRetrying });
		this.pin();
		if (data.messages) {
			this.display(data.messages);
			const last = data.messages.at(-1);
			if (data.idle && last?.role === "assistant" && last.stopReason === "error") {
				state.errorMessage = last.errorMessage ?? "Pi request failed";
			}
			if (data.idle && data.stamp && !data.conflict) {
				try { this.topology(this.reader()); }
				catch { /* The external change watcher reports conflicts. */ }
			}
		}
		this.update(changed, true);
	}

	async request<T = void>(action: WorkerAction): Promise<T> {
		await this.open();
		const worker = this.worker;
		if (!worker?.available) throw Error("Pi worker unavailable");
		return worker.request<T>(action);
	}

	childPage(id: string, before?: number) {
		if (this.identity.wiki || !this.state.activity?.agents.some(agent => agent.id === id)) throw Error("Unknown subagent");
		const manager = childHistory(this.dataDir, this.identity.id, id, this.identity.cwd);
		const messages = transcript(manager);
		const end = before ?? messages.length;
		if (!Number.isSafeInteger(end) || end < 1 || end > messages.length) {
			if (!messages.length && before === undefined) return { messages: [] };
			throw Error("Invalid subagent page");
		}
		const start = Math.max(0, end - 40);
		return { before: start || undefined, messages: messages.slice(start, end) };
	}

	async refresh() {
		if (this.worker) this.sync(await this.request<WorkerState>({ kind: "state" }));
		else await this.view();
	}

	async submit(text: string, images: ImageContent[], queue: boolean) {
		if (this.conflict) throw new RequestRejected("Resolve the changed Pi session first");
		this.admissions++;
		this.state.errorMessage = undefined;
		this.identity.interrupted = this.state.runtime!.interrupted = false;
		try {
			const result = await this.request<string>({ kind: "prompt", text, images, mode: queue ? "followUp" : "steer" });
			await this.refresh();
			return result === "handled";
		} finally { this.admissions--; }
	}

	async abort() {
		this.epoch++;
		if (this.worker) await this.worker.request({ kind: "abort" });
	}

	async fork(target?: string, position?: "at" | "before") {
		if (this.conflict && (this.running || target || !this.worker)) throw Error("Wait for the detached branch to finish before saving");
		const id = randomUUID();
		const lock = acquireSessionOwnership(join(this.dataDir, "pi"), id);
		try {
			const source = this.worker && !target ? undefined : this.reader();
			const entry = target && source?.getEntry(target);
			const editorText = entry && position === "before" && entry.type === "message" && entry.message.role === "user"
				? typeof entry.message.content === "string" ? entry.message.content : entry.message.content.filter(b => b.type === "text").map(b => b.text).join("\n")
				: undefined;
			const destination = this.worker ? await this.worker.request<{ id: string; file?: string }>({ kind: "fork", target, position, id })
				: saveBranch(source!, id, target, position);
			return { destination, editorText };
		} finally { lock.release(); }
	}

	async reload(preserveModel = false) {
		if (this.running || this.background) throw Error("Wait for the conversation to settle");
		this.epoch++;
		await this.opening;
		await this.worker?.close();
		this.conflict = this.state.runtime!.conflict = false;
		if (!preserveModel) this.identity.model = undefined;
		this.state.errorMessage = undefined;
		await this.view();
		if (!this.identity.file) await this.open();
	}

	async close() {
		this.closed = true;
		this.epoch++;
		this.unwatch?.();
		await this.opening?.catch(() => {});
		await this.worker?.close();
	}
}
