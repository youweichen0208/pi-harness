import { lastConversationTarget, messageText } from "./session-preview.js";
import { checkUpdate } from "../app-version.js";
import { readTree } from "./tree.js";
import { configuredProviders, configurePiModel } from "./model-config.js";
import { testPiModel } from "./model-test.js";
import { type ChatModelSource, sharedModels } from "./models.js";
import { readJobOutput } from "./job-output.js";
import { PiDownloads, nativeToolText } from "./downloads.js";
import { ConversationIndex, type ChatIdentity } from "./catalog.js";
import { RequestRejected } from "./connection.js";
import { workers } from "./managed-session.js";
import { WorkerCapacityError } from "./pool.js";
import { piPath, readSession, sameWorkspace } from "./session-file.js";
import { describeError } from "./ipc.js";
import { hasLegacyData } from "./storage-path.js";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { SnapshotTimings } from "../snapshot-timings.js";
import type { PluginToolEvent } from "../plugins.js";
import { buildAttachmentMessages } from "../attachments.js";
import { ClientStateStore, mergeProjectSummaries } from "../client-state.js";
import { isClientEvictable } from "../client-eviction.js";
import { validateEditorSnapshots } from "../editor-snapshot.js";
import { CodeSearch } from "../code-search.js";
import { browseDirs } from "../dir-browser.js";
import { FilesService, existingConversationFiles } from "../files-service.js";
import { promptReceiptsFor } from "../prompt-receipts.js";
import type { ClientMessage, RequestMonitorPlanStage, RequestMonitorSnapshot, ServerMessage, UiState } from "../protocol.js";
import { projectRootKey, TerminalRegistry } from "../terminal-registry.js";
import { loadCommands, saveCommandsFile } from "../terminals.js";
import { composePiPrompt, resolvePiAttachments } from "./attachments.js";
import { transcript } from "./presentation.js";
import { wikiResourcePath } from "./wiki.js";
import { assistantPaths } from "./assistant.js";
import { PiChat } from "./chat.js";
import { ProviderAuthService } from "./provider-auth.js";
import type { WikiService } from "../wiki-service.js";
import { acquireSessionOwnership } from "./ownership.js";
import { isRecord } from "./presentation.js";
import { buildSanitizedExport } from "./transcript-analyzer.js";
import { cleanupConversationArtifacts, sharedTelemetry, type RequestTelemetryStore } from "./request-telemetry-store.js";
import { remoteAssociation } from "../remote-context.js";

type Sink = (message: ServerMessage) => void;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function routeInput(chat: PiChat, text: string) {
	const input = text.trim();
	const slash = chat.identity.wiki ? undefined : /^\/([^\s]+)/u.exec(input)?.[1];
	const command = chat.commands.find(c => c.name === slash);
	const args = slash ? input.slice(slash.length + 1).trim() : "";
	const action = command?.source === "builtin" ? command.name : undefined;
	if (!command && slash && /^[a-z][\w-]*(?::.*)?$/i.test(slash)) throw Error("Unknown Pi command: /" + slash);
	if (action && ["tree", "fork", "reload"].includes(action) && args) throw Error("This command does not accept arguments");
	const planPrompt = command?.name === "plan" && !!args;
	return { input, command, action, args, planPrompt, template: command?.source === "prompt", retain: !!action || (command?.source === "extension" && !planPrompt) };
}

export class PiWorkbench {
	readonly downloads: PiDownloads;
	readonly telemetry: RequestTelemetryStore;
	readonly timings = new SnapshotTimings();
	private sinks = new Set<Sink>();
	private identities = new Map<string, ChatIdentity>();
	private chats = new Map<string, PiChat>();
	private retiring = new Map<string, Promise<void>>();
	private active!: PiChat;
	private planStages = new Map<string, RequestMonitorPlanStage>();
	private disposed = false;
	private modelTest?: { source: Sink; controller: AbortController };
	private staleCatalogs = new WeakSet<PiChat>();
	onSharedModelsSaved?: () => void;
	private revision = 0;
	private base?: { plan: boolean; id: string; rev: number; count: number; first?: UiState["messages"][number]; hadError: boolean };
	private timer?: ReturnType<typeof setTimeout>;
	private index: ConversationIndex;
	private auth?: ProviderAuthService;
	private discovered = new Map<string, ChatIdentity>();
	private legacy = false;
	private dirty = false;
	private idleSince = 0;
	private navigating = false;
	private switchingDir = false;
	private wikiOperation = false;
	private terminalRegistry = new TerminalRegistry(key => msg => {
		if (msg.type === "terminal_list" || msg.type === "terminal_output" || msg.type === "terminal_exit") {
			if (projectRootKey(this.cwd) === key) this.emit({ ...msg, workspaceId: key });
		} else this.emit(msg);
	});
	private search = new CodeSearch(msg => this.emit(msg));
	private files = new FilesService({ emit: msg => this.emit(msg), isDisposed: () => this.disposed, getCwd: () => this.cwd, getActiveCwd: () => this.cwd });
	constructor(readonly clientId: string, cwd: string, private store: ClientStateStore, private paused: () => boolean, private sharedWiki: WikiService, readonly wikiWindow = false, private toolEvent?: (event: PluginToolEvent) => void, private cwdChanged?: (cwd: string) => void, private projectAuthorized?: (id: string, path: string) => boolean, private releaseOwner?: (sessionId: string) => Promise<void>, private reclaimWorkspace?: (workspace: string) => Promise<void>, private wikiModel?: ChatModelSource) {

		const dir = piPath(join(store.dataDir, "pi"), store.dataDir);
		this.telemetry = sharedTelemetry(store.dataDir);
		this.index = new ConversationIndex(dir);
		this.index.plans.recover(clientId);
		this.downloads = new PiDownloads(join(dir, "exports"));
		for (const item of this.index.list(clientId)) {
			if (item.activeRun) {
				item.interrupted = true;
				item.activeRun = false;
				this.index.save(item);
			}
			this.identities.set(item.id, item);
		}
		const candidate = wikiWindow ? cwd : store.get(clientId).lastCwd || cwd;
		const initial = projectRootKey(candidate) ? resolve(candidate) : projectRootKey(cwd) ? resolve(cwd) : null;
		if (!initial) throw Error("Workspace unavailable");
		this.active = this.chat(this.selected(initial) ?? this.create(initial));
		this.legacy = !wikiWindow && hasLegacyData(store.dataDir) && this.index.noteLegacy(clientId);
		this.active.state.runtime!.legacyData = this.legacy;
		this.save();
	}

	private selected(cwd: string) {
		const id = this.index.selected(this.clientId, cwd);
		const active = id ? this.identities.get(id) : undefined;
		return active && !!active.wiki === this.wikiWindow && active.cwd === cwd && (!active.file || existsSync(active.file)) ? active : undefined;
	}

	get cwd() { return this.active.identity.cwd; }
	get conversationId() { return this.active.identity.id; }
	get chatModelSource(): ChatModelSource | undefined {
		const { model, runtime, wiki } = this.active.state;
		if (this.wikiWindow || wiki || this.navigating || !runtime?.ready || !runtime.profile || !model) return;
		return { profile: runtime.profile, provider: model.provider, id: model.id, available: this.active.models };
	}
	get switchingWorkspace() { return this.switchingDir; }
	get activeCount() { return [...this.chats.values()].filter(chat => chat.busy).length; }
	get queuedCount() { return [...this.chats.values()].reduce((count, {state}) => count + state.queue.steering.length + state.queue.followUp.length, 0); }
	get busy() { return this.navigating || [...this.chats.values()].some(c => c.busy); }
	evictable(now: number, idleMs: number) {
		return isClientEvictable({
			socketCount: this.sinks.size, idleSince: this.idleSince,
			streamingConversations: this.activeCount, queuedMessages: this.queuedCount,
			liveTerminals: this.terminalRegistry.liveCount(), switchingWorkspace: this.navigating || this.wikiOperation,
			disposed: this.disposed,
		}, now, idleMs);
	}
	private create(cwd: string) {
		const now = Date.now();
		const identity: ChatIdentity = { id: randomUUID(), wiki: this.wikiWindow, owner: this.clientId, created: now, updated: now, count: 0, cwd };
		if (this.wikiWindow && this.wikiModel) {
			identity.model = { provider: this.wikiModel.provider, modelId: this.wikiModel.id };
			identity.wikiUsesChatModel = true;
		}
		this.identities.set(identity.id, identity); this.index.save(identity); return identity;
	}
	private chat(identity: ChatIdentity) {
		const previous = this.chats.get(identity.id); if (previous) return previous;
		const chat: PiChat = new PiChat(identity, this.store.dataDir, msg => this.emit(msg), (save, checkpoint) => {
			if (this.disposed) return;
			if (save) { chat.identity.updated = Date.now(); this.index.save(chat.identity); }
			if (checkpoint && this.active === chat) {
				clearTimeout(this.timer);
				this.timer = undefined;
				this.flushSnapshot();
			} else this.timer ??= setTimeout(() => { this.timer = undefined; this.flushSnapshot(); }, 60);
		}, () => this.active === chat, {
			journal: this.index.plans,
			replace: (previous, next) => {
				this.identities.set(previous.id, previous);
				this.identities.set(next.id, next);
				this.chats.delete(previous.id);
				this.chats.set(next.id, chat);
				this.catalogs();
				this.flushSnapshot(true);
			},
		}, this.index.jobs, this.sharedWiki, this.telemetry);
		this.chats.set(identity.id, chat);
		return chat;
	}
	/** Removing a chat from the picker is synchronous. Its session lock is
	 * released later, after Pi finishes shutdown and drains stdout. */
	private retire(chat: PiChat) {
		const { id } = chat.identity;
		if (this.chats.get(id) !== chat) return this.retiring.get(id) ?? Promise.resolve();
		this.chats.delete(id);
		const done = chat.close().finally(() => {
			this.retiring.delete(id);
			if (!this.disposed && this.active === chat) this.active = this.chat(chat.identity);
		});
		this.retiring.set(id, done);
		return done;
	}
	async reapIdle() {
		const cutoff = Date.now() - 15 * 60_000;
		for (const chat of this.chats.values()) {
			if (this.disposed || this.navigating || this.wikiOperation) return;
			if (chat === this.active || chat.busy || chat.state.queue.steering.length || chat.state.queue.followUp.length || chat.identity.updated > cutoff) continue;
			await this.retire(chat);
		}
	}
	private save() {
		this.index.save(this.active.identity, true);
		this.dirty = false;
	}
	private emit(message: ServerMessage) {
		if (this.disposed) return;
		if (message.type === "tool_status") this.toolEvent?.({ phase: message.running ? "start" : "end", toolName: message.toolName, conversationId: message.conversationId, isError: message.isError });
		for (const sink of this.sinks) sink(message);
	}
	attach(sink: Sink) {
		this.sinks.add(sink); this.idleSince = 0; this.flushSnapshot(true);
		this.active.replay(sink); this.auth?.replay(); this.terminals();
	}
	detach(sink: Sink) {
		if (!this.sinks.delete(sink)) return;
		if (this.modelTest?.source === sink) this.modelTest.controller.abort();
		if (!this.sinks.size) this.idleSince = Date.now();
	}
	async releaseDisconnectedChat(sessionId: string): Promise<boolean> {
		if (this.wikiWindow && this.active.identity.id === sessionId && (this.sinks.size || this.active.busy))
			throw Error("Wiki conversation is active in another window");
		if (this.wikiWindow && this.active.identity.id === sessionId) {
			const previous = this.active;
			this.active = this.chat(this.create(previous.identity.cwd));
			await this.retire(previous);
			this.save();
		}
		if (this.wikiWindow) this.identities.delete(sessionId);
		if (this.sinks.size || this.terminalRegistry.liveCount()) return false;
		const closing = this.retiring.get(sessionId);
		if (closing) { await closing; return true; }
		const chat = this.chats.get(sessionId);
		if (!chat || chat.busy) return false;
		await this.retire(chat);
		return true;
	}
	async reclaimIdleWiki(workspace: string): Promise<void> {
		if (!this.wikiWindow || this.terminalRegistry.liveCount()) return;
		const key = projectRootKey(workspace) ?? workspace;
		for (const chat of [...this.chats.values()]) {
			if ((projectRootKey(chat.identity.cwd) ?? chat.identity.cwd) !== key) continue;
			if (chat === this.active && this.sinks.size > 0) continue;
			if (chat.running) continue;
			await this.retire(chat);
		}
	}
	/** Reopen inactive conversations only on their next visit. Never interrupt
	 * a turn, a native handoff, or an assistant that is waiting for input. */
	modelsChanged(refreshActive = true) {
		for (const chat of this.chats.values()) {
			if (chat.isOpen || chat.state.runtime?.ready) this.staleCatalogs.add(chat);
		}
		if (refreshActive && this.sinks.size && !this.busy && !this.wikiOperation && !this.paused() && !this.disposed)
			void this.initialize().catch(error => this.emit({ type: "notice", level: "error", text: "Could not refresh Pi models: " + describeError(error) }));
	}

	private async openWithCatalog(chat: PiChat) {
		if (!chat.busy && this.staleCatalogs.delete(chat)) await chat.reload(true);
		else await chat.view();
		if (!chat.identity.file && !chat.identity.wiki && !chat.state.runtime?.needsModel) await chat.open();
	}

	private report(chat: PiChat, error: unknown) {
		if (error instanceof WorkerCapacityError) this.emit({ type: "worker_capacity", limit: error.limit, busy: error.busy });
		this.emit({ type: "notice", conversationId: chat.identity.id, level: "error", text: describeError(error) });
	}

	async initialize() {
		const closing = this.retiring.get(this.conversationId);
		if (closing) await closing;
		if (this.disposed) return;
		const chat = this.active;
		if (this.wikiWindow) await this.reclaimWorkspace?.(chat.identity.cwd);
		try { await this.openWithCatalog(chat); } catch (error) { chat.state.errorMessage = describeError(error); this.report(chat, error); }
		if (this.disposed || this.active !== chat) return;
		this.catalogs(); this.flushSnapshot(true);
	}
	private catalogs() {
		this.emit({ type: "models", accounts: this.active.accounts, models: this.active.models.map(({ provider, id, name, reasoning, vision }) => ({ id: provider + "/" + id, provider, name, reasoning, vision })) });
		this.emit({ type: "slash_commands", commands: this.active.commands });
		this.sessions(); this.projects();
	}
	private projects() {
		const state = this.store.get(this.clientId);
		const groups = new Map<string, { path: string; lastUsed: number; firstAdded: number; conversationCount: number }>();
		for (const item of this.identities.values()) {
			if (item.foldedUnder) continue;
			const group = groups.get(item.cwd) ?? { path: item.cwd, lastUsed: 0, firstAdded: item.created, conversationCount: 0 };
			group.lastUsed = Math.max(group.lastUsed, item.updated); group.firstAdded = Math.min(group.firstAdded, item.created); group.conversationCount++;
			groups.set(item.cwd, group);
		}
		this.emit({ type: "projects", projects: mergeProjectSummaries(state.projects, [...groups.values()], new Set(state.removedProjects)) });
	}

	private sessions() {
		const rows = new Map<string, ChatIdentity>();
		this.discovered.clear();
		if (!this.wikiWindow) for (const entry of this.index.discover(this.clientId, this.cwd)) {
			if (this.identities.get(entry.id)?.foldedUnder) continue;
			if (!this.identities.has(entry.id)) this.discovered.set(entry.id, entry);
			rows.set(entry.id, entry);
		}
		for (const saved of this.identities.values()) {
			if (saved.cwd === this.cwd && !saved.foldedUnder && (!saved.file || existsSync(saved.file))) rows.set(saved.id, saved);
		}
		this.emit({ type: "sessions", cwd: this.cwd, sessions: [...rows.values()].filter(c => c.count && !c.foldedUnder)
			.sort((a,b) => b.created - a.created).map(c => ({
				path: c.file ?? c.id, name: c.title, firstMessage: c.title ?? "", messageCount: c.count,
				modified: c.updated, created: c.created, source: this.discovered.has(c.id) ? "tui" : "web",
			})) });
	}

	private resolveSession(path: string) {
		const match = (c: ChatIdentity) => c.cwd === this.cwd && !c.foldedUnder && (c.id === path || c.file === path);
		const saved = [...this.identities.values()].find(match);
		if (saved) return saved;
		const item = [...this.discovered.values()].find(match);
		if (!item?.file) return;
		readSession(item.file, item.cwd, item.id);
		this.index.claim(item);
		this.identities.set(item.id, item);
		this.discovered.delete(item.id);
		return item;
	}

	flushSnapshot(force = false) {
		if (this.disposed) return;
		if (this.dirty) this.save();
		const state = this.active.state;
		state.planParent = this.active.identity.planParent;
		const { messages, ...light } = state;
		const rev = ++this.revision;
		const before = this.base;
		// An omitted optional field survives a delta merge. Clear a previous
		// provider error with a full frame before streaming the next answer.
		if (!force && before?.id === this.conversationId && before.plan === !!state.plan && !(before.hadError && !state.errorMessage) && before.first === messages[0] && before.count <= messages.length)
			this.emit({ type: "snapshot_delta", conversationId: this.conversationId, rev, baseRev: before.rev, appended: messages.slice(before.count), state: { ...light, rev, version: rev } });
		else this.emit({ type: "snapshot", state: { ...state, rev, version: rev, messages: [...messages] } });
		this.base = { plan: !!state.plan, id: this.conversationId, rev, count: messages.length, first: messages[0], hadError: !!state.errorMessage };
		this.emit({ type: "conversations", activeId: this.conversationId, conversations: [...this.chats.values()].filter(c => c.identity.cwd === this.cwd).map(c => ({
			id: c.identity.id, cwd: c.identity.cwd, title: c.identity.title ?? "新对话", createdAt: c.identity.created, messageCount: c.identity.count, isStreaming: c.state.isStreaming, sessionFile: c.identity.file,
		})) });
	}
	private terminals() {
		const key = projectRootKey(this.cwd) ?? this.cwd, manager = this.terminalRegistry.get(key);
		this.emit({ type: "terminal_list", workspaceId: key, terminals: manager?.list() ?? [] });
		for (const item of manager?.replay() ?? []) this.emit({ type: "terminal_output", workspaceId: key, ...item, reset: true });
	}
	private async select(identity: ChatIdentity, openInBackground = false) {
		if (this.paused() || this.navigating || this.active.plans.busy || identity.foldedUnder) throw Error("Conversation navigation unavailable");
		this.navigating = true;
		this.switchingDir = identity.cwd !== this.active.identity.cwd;
		try {
			const closing = this.retiring.get(identity.id);
			if (closing) await closing;
			if (this.disposed) throw Error("Client disconnected");
			if (this.wikiWindow) {
				for (const [id, chat] of [...this.chats]) {
					if (id === identity.id || chat === this.active || chat.running) continue;
					await this.retire(chat);
				}
				await this.reclaimWorkspace?.(identity.cwd);
			}
			const previous = this.active;
			const target = this.chat(identity);
			if (!openInBackground) await this.openWithCatalog(target);
			if (this.disposed) throw Error("Client disconnected");
			this.active = target;
			if (previous !== target) void this.downloads.discardPending().catch(error => console.warn("Pi export cleanup failed", error));
			if (this.wikiWindow && previous !== target && !previous.running) {
				const wait = !openInBackground || !previous.busy;
				const release = this.retire(previous).catch(() => {});
				if (wait) await release;
			}
			if (!this.wikiWindow) { this.store.remember(this.clientId, identity.cwd); this.cwdChanged?.(identity.cwd); }
			// The client clears the previous workspace's tabs and sessions on
			// snapshot. Its new lists and replay must follow that boundary.
			this.save(); this.flushSnapshot(true); this.active.replay(m => this.emit(m)); this.terminals(); this.catalogs();
			if (openInBackground) void this.initialize();
		} finally { this.navigating = false; this.switchingDir = false; }
	}

	private async forkChat(chat: PiChat, entryId?: string, position?: "at" | "before") {
		const { destination, editorText } = await chat.fork(entryId, position);
		const next: ChatIdentity = { ...chat.identity, id: destination.id, file: destination.file, planParent: undefined,
			foldedUnder: undefined, activeRun: false, interrupted: false, created: Date.now(), updated: Date.now() };
		this.index.claim(next);
		this.identities.set(next.id, next);
		if (this.active !== chat) throw Error("Conversation changed");
		await this.select(next);
		const target = this.active;
		// Only release a detached worker after its branch and index are durable.
		if (chat.state.runtime?.conflict) await this.retire(chat);
		return { target, editorText };
	}
	async prompt(msg: Extract<ClientMessage, { type: "prompt" }>) {
		const chat = this.active, id = msg.requestId ?? randomUUID(), target = { cwd: this.cwd, conversationId: this.conversationId, sessionId: this.conversationId };
		const receipts = promptReceiptsFor(join(this.store.dataDir, "pi"));
		const prior = receipts.begin(this.clientId, id, { text: msg.text, operation: msg.operation, excludeFromContext: msg.excludeFromContext, attachments: msg.attachments, queue: msg.queue, target: msg.target, wikiProject: msg.wikiProject }, target);
		if (prior) { this.emit(prior); return prior.ok; }
		let dispatched = false, wikiAdmission = false;
		try {
			const check = chat.checkpoint();
			if (this.paused()) throw Error("Service quiesced");
			if (this.navigating || this.wikiOperation || msg.target && (target.cwd !== msg.target.cwd || target.sessionId !== msg.target.sessionId || target.conversationId !== msg.target.conversationId)) throw Error("Conversation changed");
			const op = msg.operation;
			if (chat.identity.wiki) {
				if (chat.busy || op || msg.queue) throw Error("Wait for the Wiki conversation to settle");
				wikiAdmission = this.wikiOperation = true;
				const project = msg.wikiProject;
				const authorized = () => !!project && typeof project.workspaceId === "string" && typeof project.path === "string" &&
					this.active === chat && !this.paused() && !this.disposed && !!this.projectAuthorized?.(project.workspaceId, project.path);
				if (project && !authorized()) throw Error("Wiki project unavailable");
				for (const a of msg.attachments ?? []) {
					if (!a.imageData && !a.fileData && !a.nativeRef && !a.editorSnapshot && a.path) wikiResourcePath(target.cwd, a.path);
				}
				await chat.wikiSource(project?.path, authorized);
			} else if (msg.wikiProject) throw Error("Unexpected Wiki project");
			if (op !== undefined && (op !== "bash" || !msg.target || !msg.requestId || msg.queue || msg.attachments?.length)) throw Error("Invalid input");
			if (msg.excludeFromContext !== undefined && (op !== "bash" || typeof msg.excludeFromContext !== "boolean")) throw Error("Invalid Bash context");
			if (typeof msg.text !== "string" || !msg.text.trim() && !msg.attachments?.length) throw Error("Empty prompt");
			if (op === "bash" && (msg.text.includes("\0") || msg.text.length > 16000)) throw Error("Invalid Bash command");
			await chat.open();
			check();
			if (this.active !== chat || this.paused() || this.navigating || chat.state.runtime?.tui) throw Error("Conversation changed");
			if (chat.plans.busy) throw Error("Plan handoff in progress");
			if (chat.state.runtime?.bashRunning) throw Error("A Bash command is still running");
			const { input, command, action, template, retain, args, planPrompt } = routeInput(chat, msg.text);
			const pending = retain ? undefined : msg.attachments;
			validateEditorSnapshots(target.cwd, pending);
			const attachments = await resolvePiAttachments(chat, pending);
			const asides = await buildAttachmentMessages({ cwd: target.cwd, clientId: this.clientId, emit: m => this.emit(m) }, attachments);
			const withPlanAttachments = planPrompt && !!pending?.length;
			const { message, images } = composePiPrompt(withPlanAttachments ? args : msg.text, asides, template);
			check();
			if (this.active !== chat || this.paused() || this.navigating) throw Error("Conversation changed");
			let local: boolean;
			if (op === "bash") {
				dispatched = true;
				await chat.request({ kind: "bash", command: msg.text, excludeFromContext: msg.excludeFromContext ?? true });
				local = true;
			} else if (action === "compact") {
				await chat.request({ kind: "compact", instructions: args });
				local = true;
			} else if (action === "reload") {
				await chat.reloadResources(id);
				if (chat === this.active) this.catalogs();
				local = true;
			} else if (action === "queue") {
				if (!args || /^[!/]/.test(args)) throw Error("Use /queue <message>");
				dispatched = true;
				await chat.submit(args, [], true);
				local = true;
			} else if (action === "export") {
				// Browser exports must stay scoped and redacted. HTML is produced by Pi.
				const match = /^\/export(?:[\s:]+(html|jsonl))?$/.exec(input);
				if (!match) throw Error("Use /export html or /export jsonl");
				this.emit(await this.downloads.prepare(chat, match[1] === "jsonl" ? "jsonl" : "html", () => !this.disposed && this.active === chat));
				local = true;
			} else if (action === "tree" || action === "fork") {
				this.emit({ type: "tree_open", conversationId: chat.identity.id, mode: action }); local = true;
			} else if (withPlanAttachments) {
				await chat.request({ kind: "plan", generation: chat.state.runtime?.runtimeId ?? "", action: { kind: "mode", mode: "plan", action: "enter" } });
				dispatched = true;
				local = await chat.submit(message, images, !!msg.queue);
			} else {
				dispatched = true;
				local = await chat.submit(message, images, !!msg.queue);
			}
			this.emit(receipts.finish(this.clientId, { type: "prompt_result", requestId: id, conversationId: target.conversationId, sessionId: target.sessionId,
				ok: true, ...(local || retain && command?.source === "extension" ? { commandExecuted: true } : {}), ...(retain ? { attachmentsConsumed: false } : {}) }));
			return true;
		} catch (error) {
			if (wikiAdmission) chat.wiki?.revokeSource();
			const unknown = dispatched && !(error instanceof RequestRejected);
			this.emit(receipts.finish(this.clientId, { type: "prompt_result", requestId: id, conversationId: target.conversationId, sessionId: target.sessionId, ok: false, receipt: unknown ? "unknown" : "rejected" }));
			throw error;
		} finally { if (wikiAdmission) this.wikiOperation = false; }
	}

	private async accounts() {
		if (!this.auth) {
			const registry = await sharedModels();
			const deviceId = randomUUID();
			this.auth ??= new ProviderAuthService(() => registry, message => this.emit(message), async () => {
				await this.active.refreshModels(true);
				this.modelsChanged();
				this.onSharedModelsSaved?.();
			}, () => deviceId);
		}
		return this.auth;
	}

	async handle(msg: ClientMessage, source?: Sink) {
		const chat = this.active;
		try {
			if (chat.state.runtime?.tui && !["pi_tui", "get_state", "prompt", "query_prompt_receipt", "list_sessions",
				"list_projects", "get_settings", "get_git_branch", "list_commands", "list_files", "terminal_replay", "terminal_resize",
				"terminal_input", "terminal_kill"].includes(msg.type)) throw Error("Return from Pi TUI first");
			if (this.paused() && ["terminal_create","run_command","prompt","set_model","set_thinking","new_chat"].includes(msg.type) && msg.type !== "prompt") throw Error("Service paused");
			if ((msg.type === "set_model" || msg.type === "set_thinking" || msg.type === "set_cache_warming" || msg.type === "get_cache_warming")
				&& (this.navigating || msg.conversationId !== undefined && msg.conversationId !== this.conversationId)) throw Error("Conversation changed");
			switch (msg.type) {
				case "pi_tui":
					if (this.navigating || msg.action === "open" && this.paused()) throw Error("Conversation changed");
					try { await chat.tui(msg); }
					finally { if (msg.action === "open" && this.active === chat && !this.disposed) this.catalogs(); }
					return;
				case "pi_permission":
					if (msg.conversationId !== this.conversationId || this.paused() || this.navigating) throw Error("Conversation changed");
					chat.setPermission(msg.key, msg.enabled, msg.version); return;
				case "pi_interaction": {
					const result = { type: "pi_interaction_result" as const, requestId: msg.requestId, conversationId: msg.conversationId };
					const reply = source ?? ((response: ServerMessage) => this.emit(response));
					try {
						if (!msg.requestId || this.paused() || this.navigating || msg.conversationId !== this.conversationId) throw Error("Conversation changed");
						await chat.plans.interact(msg);
						this.flushSnapshot(true);
						reply({ ...result, ok: true });
					} catch (error) {
						this.flushSnapshot(true);
						reply({ ...result, ok: false, error: describeError(error) });
					}
					return;
				}
				case "plan_history": {
					const result = { type: "plan_history_result" as const, requestId: msg.requestId, conversationId: msg.conversationId };
					const reply = source ?? ((response: ServerMessage) => this.emit(response));
					try {
						if (msg.conversationId !== this.conversationId || this.navigating) throw Error("Conversation changed");
						const histories: UiState["messages"][] = [];
						let current = chat.identity;
						const seen = new Set([current.id]);
						while (current.planParent) {
							const old = this.identities.get(current.planParent);
							if (!old?.file || old.foldedUnder !== current.id || seen.has(old.id) || old.cwd !== chat.identity.cwd) throw Error("Invalid plan history");
							histories.unshift(transcript(readSession(old.file, old.cwd, old.id)));
							seen.add(old.id);
							current = old;
						}
						reply({ ...result, messages: histories.flat() });
					} catch (error) { reply({ ...result, error: describeError(error) }); }
					return;
				}
				case "dialog_response": if (msg.conversationId === chat.identity.id) await chat.answer(msg.id, msg.value); return;
				case "prompt": await this.prompt(msg); return;
				case "query_prompt_receipt": this.emit(promptReceiptsFor(join(this.store.dataDir, "pi")).query(this.clientId, msg.requestId)); return;
				case "abort": await chat.abort(); return;
				case "pi_last_assistant": {
					if (msg.conversationId !== this.conversationId || this.navigating) throw Error("Conversation changed");
					const reply = source ?? ((result: ServerMessage) => this.emit(result));
					const { requestId, conversationId } = msg;
					const text = msg.target ? lastConversationTarget(chat.state.messages, msg.target) :
						messageText(chat.state.messages.findLast(m => m.role === "assistant"));
					reply({ type: "pi_last_assistant_result", conversationId, requestId, text });
					return;
				}
				case "pi_model_picker": {
					if (msg.conversationId !== this.conversationId || this.navigating) throw Error("Conversation changed");
					const query = String(msg.query ?? "").trim().toLowerCase();
					const available = chat.models.filter(m => (m.provider + "/" + m.id + " " + m.name).toLowerCase().includes(query));
					const rows = available.slice(0, Math.min(500, Math.max(1, msg.limit ?? 100))).map(m => {
						const current = m.id === chat.state.model?.id && m.provider === chat.state.model.provider;
						return { provider: m.provider, id: m.id, name: m.name, current, thinking: m.thinking,
							thinkingLevel: current ? chat.state.thinkingLevel : undefined };
					});
					(source ?? (m => this.emit(m)))({ type: "pi_model_picker_result", conversationId: this.conversationId,
						requestId: msg.requestId, recent: 0, total: available.length, rows });
					return;
				}
				case "pi_set_todos":
				case "job_cancel": {
					if (msg.conversationId !== this.conversationId || this.navigating || this.paused() || chat.identity.wiki ||
						chat.state.runtime?.tui) throw Error("Tasks unavailable");
					if (msg.type === "job_cancel") {
						if (!chat.isOpen || !chat.state.activity?.jobs?.some(j => j.id === msg.id && j.status === "running")) throw Error("Unknown job");
						await chat.request({ kind: "job_cancel", id: msg.id });
					} else {
						if (chat.state.plan || chat.plans.busy) throw Error("Tasks unavailable");
						await chat.open();
						if (chat !== this.active || chat.identity.id !== msg.conversationId) throw Error("Conversation changed");
						await chat.request({ kind: "todos", phases: msg.phases });
					}
					await chat.refresh();
					return;
				}
				case "pi_activity":
					if (msg.conversationId !== this.conversationId || this.navigating || this.paused()) throw Error("Conversation changed");
					if (msg.action === "transcript" && msg.id) {
						const base = { type: "pi_subagent_transcript" as const, conversationId: msg.conversationId, subagentId: msg.id, requestId: msg.requestId };
						const reply = source ?? ((response: ServerMessage) => this.emit(response));
						try { reply({ ...base, ...chat.childPage(msg.id, msg.before) }); }
						catch { reply({ ...base, unavailable: true, messages: [] }); }
						return;
					}
					if (msg.action === "steer" || msg.action === "cancel") {
						if (!chat.isOpen || !chat.state.activity?.agents.some(agent => agent.status === "running" && (!msg.id || msg.id === agent.id))) throw Error("Unknown subagent");
						await chat.request({ kind: "child", action: msg.action, id: msg.id, text: msg.text });
					}
					else if (msg.action === "compact") await chat.request({ kind: "compact", instructions: msg.text });
					else if (msg.action === "abort_retry" || msg.action === "abort_bash") await chat.abort();
					else if (msg.action !== "refresh") throw Error("Unsupported activity action");
					await chat.refresh();
					this.flushSnapshot();
					return;
				case "pi_model_catalog":
				case "pi_test_model": {
					const { requestId, conversationId } = msg;
					if (!source || !this.sinks.has(source) || typeof requestId !== "string" || !uuid.test(requestId) ||
						conversationId !== this.conversationId || this.disposed || this.navigating || this.paused()) throw Error("Model settings unavailable");
					const profile = chat.state.runtime?.profile;
					if (msg.type === "pi_model_catalog") {
						try {
							if (!profile) throw Error("No active profile");
							source({ type: "pi_model_catalog_result", requestId, conversationId, providers: configuredProviders(profile) });
						} catch (error) {
							source({ type: "pi_model_catalog_result", requestId, conversationId, providers: [], unavailable: true, error: describeError(error) });
						}
						return;
					}
					const reply = { type: "pi_test_model_result", requestId, conversationId } as const;
					if (!profile || this.modelTest) {
						source({ ...reply, status: this.modelTest ? "busy" : "invalid", elapsedMs: 0 });
						return;
					}
					const started = performance.now(), controller = new AbortController();
					this.modelTest = { source, controller };
					try {
						const result = await testPiModel(profile, msg, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
						if (!controller.signal.aborted && this.active === chat && this.sinks.has(source)) {
							source({ ...reply, ...result, elapsedMs: Math.round(performance.now() - started) });
						}
					} finally { this.modelTest = undefined; }
					return;
				}
				case "pi_configure_model": {
					if (msg.conversationId !== this.conversationId || this.paused() || this.busy) throw Error("Wait for this conversation to be idle");
					if (msg.profile && !["chat", "wiki", "ssh", "playground", "all"].includes(msg.profile)) throw Error("Invalid model profile");
					await configurePiModel(chat.state.runtime!.profile, msg);
					await chat.refreshModels(true);
					this.modelsChanged(false);
					this.onSharedModelsSaved?.();
					this.staleCatalogs.delete(chat);
					await chat.reload(true);
					this.catalogs(); this.flushSnapshot(true); return;
				}
				case "pi_recheck":
					await chat.refreshModels(true);
					await this.openWithCatalog(chat);
					this.catalogs(); this.flushSnapshot(true); return;
				case "set_run_settings":
					if (msg.conversationId !== this.conversationId || this.paused()) throw Error("Conversation changed");
					await chat.request({ kind: "settings",
						autoCompaction: typeof msg.autoCompaction === "boolean" ? msg.autoCompaction : undefined,
						autoRetry: typeof msg.autoRetry === "boolean" ? msg.autoRetry : undefined,
						steeringMode: msg.steeringMode === "all" || msg.steeringMode === "one-at-a-time" ? msg.steeringMode : undefined,
						followUpMode: msg.followUpMode === "all" || msg.followUpMode === "one-at-a-time" ? msg.followUpMode : undefined,
					});
					await chat.refresh();
					return;
				case "clear_queue":
					if (msg.conversationId !== this.conversationId || this.navigating || !chat.isOpen) throw Error("Conversation changed");
					await chat.request({ kind: "clearQueue" });
					await chat.refresh();
					return;
				case "tree_abort_summary": {
					const { reqId, conversationId } = msg;
					try {
						if (conversationId !== this.conversationId || this.navigating || this.paused()) throw Error("Conversation unavailable");
						await chat.abort();
						this.emit({ type: "tree_navigate_result", conversationId, reqId, status: "aborted" });
					} catch (error) { this.emit({ type: "tree_navigate_result", conversationId, reqId, status: "error", error: (error as Error).message }); }
					return;
				}
				case "tree_get": case "tree_content": case "tree_preview": case "tree_label": case "tree_navigate": case "session_fork": case "session_clone": case "session_reopen": {
					const { reqId, conversationId } = msg;
					try {
						if (conversationId !== this.conversationId || this.navigating || this.paused()) throw Error("Conversation unavailable");
						if (msg.type === "session_reopen") { await chat.reload(); if (this.active === chat) this.catalogs(); }
						else if (msg.type === "session_clone") {
							const { target } = await this.forkChat(chat);
							this.emit({ type: "tree_navigate_result", conversationId: target.identity.id, reqId, status: "ok" });
							return;
						} else {
							const tree = readTree(chat.reader(), msg.type === "tree_get" ? msg.filter : undefined, msg.type === "tree_get" ? msg.query : undefined);
							if (this.active !== chat) throw Error("Conversation changed");
							if (msg.type === "tree_get") {
								this.emit({ type: "tree", conversationId, reqId, nodes: tree.nodes, revision: tree.revision, leafId: tree.leafId, truncated: tree.truncated }); return;
							}
							const id = "targetId" in msg ? msg.targetId : "entryId" in msg ? msg.entryId : undefined;
							const entry = id ? tree.byId.get(id) : undefined;
							if (id && !entry) throw Error("Unknown Pi entry");
							if (msg.type === "tree_content") {
								const m = entry?.message;
								const text = tree.content(entry!);
								this.emit({ type: "tree_content_result", conversationId, reqId, entryId: msg.entryId, content: isRecord(m) && m.role === "user" ? text : text.slice(0, 256000), toolCallId: isRecord(m) && typeof m.toolCallId === "string" ? m.toolCallId : undefined }); return;
							}
							if (msg.type === "tree_preview") {
								const target = tree.path(msg.targetId), abandoned = [...tree.active].filter(k => !target.has(k));
								this.emit({ type: "tree_preview_result", conversationId, reqId, entryCount: abandoned.length, commonAncestorId: [...tree.active].find(k => target.has(k)) ?? null }); return;
							}
							if (msg.type === "tree_label") await chat.request({ kind: "label", target: msg.entryId, label: msg.label ?? undefined });
							else if (msg.type === "tree_navigate") {
								if (msg.abortRunning) await chat.abort();
								const data = await chat.request<{ text?: string; cancelled: boolean }>({ kind: "navigate", target: msg.targetId,
									summarize: msg.summary !== "none", instructions: msg.customInstructions });
								await chat.refresh(); this.flushSnapshot(true);
								this.emit({ type: "tree_navigate_result", conversationId, reqId, status: data.cancelled ? "cancelled" : "ok", editorText: data.text }); return;
							} else {
								const { editorText, target } = await this.forkChat(chat, msg.entryId, msg.position);
								this.emit({ type: "tree_navigate_result", conversationId: target.identity.id, reqId, status: "ok", editorText });
								return;
							}
						}
						this.flushSnapshot(true); this.emit({ type: "tree_navigate_result", conversationId, reqId, status: "ok" });
					} catch (error) { this.emit({ type: "tree_navigate_result", conversationId, reqId, status: "error", error: (error as Error).message }); }
					return;
				}
				case "edit_message": {
					if (chat.busy || this.navigating || this.paused() || msg.conversationId && msg.conversationId !== this.conversationId || this.wikiWindow) throw Error("Conversation unavailable for edit");
					await chat.refresh();
					const original = chat.state.messages.find(m => m.id === msg.messageId && m.role === "user");
					if (!original?.entryId || msg.entryId && original.entryId !== msg.entryId || typeof msg.text !== "string" ||
						!msg.text.trim()) throw Error("Original Pi entry unavailable");
					const { action, template, retain } = routeInput(chat, msg.text);
					if (action || retain || /^\/[a-z][\w-]*(?:\s|:|$)/i.test(msg.text.trim()) && !template) throw Error("Use the composer for this command");
					const attachments = await resolvePiAttachments(chat, msg.attachments);
					const asides = await buildAttachmentMessages({ cwd: chat.identity.cwd, clientId: this.clientId, emit: m => this.emit(m) }, attachments);
					const prompt = composePiPrompt(msg.text, asides, template);
					if (!prompt.message.trim() && !prompt.images.length) throw Error("Empty edit");
					if (this.active !== chat || chat.busy || this.navigating) throw Error("Conversation changed");
					let target = chat;
					if (msg.newSession) ({ target } = await this.forkChat(chat, original.entryId, "before"));
					else {
						const result = await chat.request<{ cancelled: boolean }>({ kind: "navigate", target: original.entryId });
						if (result.cancelled) throw Error("Pi cancelled the edit");
						await chat.refresh(); this.flushSnapshot(true);
					}
					if (this.active !== target || this.navigating || target.busy || this.paused()) throw Error("Conversation changed");
					await target.submit(prompt.message, prompt.images, false); return;
				}
				case "rename_session": case "delete_session": {
					const target = this.resolveSession(msg.path);
					if (!target || this.wikiWindow || this.paused() || this.navigating) throw Error("Unknown conversation");
					const closing = this.retiring.get(target.id);
					if (closing) await closing;
					const runtime = this.chats.get(target.id);
					if (runtime?.busy) throw Error("Conversation busy");
					if (msg.type === "rename_session") {
						const title = msg.name?.trim(); if (!title || title.length > 120) throw Error("Invalid conversation name");
						await this.chat(target).request({ kind: "name", name: title });
						target.title = title;
						this.index.save(target);
					} else {
						if (target.id === this.conversationId) await this.select(this.create(this.cwd));
						await runtime?.close(); this.chats.delete(target.id);
						const lock = acquireSessionOwnership(join(this.store.dataDir, "pi"), target.id);
						try {
							if (target.file && existsSync(target.file)) {
								readSession(target.file, target.cwd, target.id);
								rmSync(target.file);
							}
							const parent = this.index.remove(target);
							if (parent) this.identities.set(parent.id, parent);
							this.index.jobs.forget(this.store.dataDir, this.clientId, target.id);
							cleanupConversationArtifacts(this.store.dataDir, target.id, this.telemetry);
							this.identities.delete(target.id);
						} finally { lock.release(); }
					}
					this.save(); this.catalogs(); this.flushSnapshot(true); return;
				}
				case "get_state": this.flushSnapshot(true); return;
				case "check_update": await checkUpdate(msg => this.emit(msg)); return;
				case "get_commands": this.emit({ type: "slash_commands", commands: chat.commands }); return;
				case "list_models": await chat.refreshModels(); this.catalogs(); return;
				case "provider_auth_response": this.auth?.respond(msg.requestId, msg.promptId, msg.value); return;
				case "provider_auth_cancel": this.auth?.cancel(msg.requestId); return;
				case "login_provider": case "list_logout_accounts": case "logout_provider": {
					if (this.wikiWindow || this.busy || this.paused() || this.conversationId !== msg.conversationId) throw Error("Account unavailable");
					const { provider, conversationId } = msg;
					const auth = await this.accounts();
					if (msg.type === "login_provider") return auth.login(provider);
					const runtime = await sharedModels();
					if (msg.type === "logout_provider") {
						if (msg.credentialId !== 1) throw Error("Unknown account");
						await auth.logout(provider);
					}
					const accounts = (await runtime.listCredentials()).filter(c => c.providerId === provider).map(c => ({
						provider, label: provider, type: c.type === "oauth" ? "oauth" as const : "api_key" as const, active: true, credentialId: 1,
					}));
					(source ?? (m => this.emit(m)))({ type: "logout_accounts", requestId: msg.requestId, provider, conversationId, accounts });
					return;
				}
				case "set_model": {
					await chat.open();
					if (this.active !== chat || this.navigating) throw Error("Conversation changed");
					const key = typeof msg.modelId === "string" ? msg.modelId : "";
					const slash = key.indexOf("/");
					if (slash < 1 || slash === key.length - 1 || key.length > 2048 || /[\x00-\x1f]/.test(key)) throw Error("Invalid model reference");
					const model = { provider: key.slice(0, slash), modelId: key.slice(slash + 1), thinkingLevel: msg.thinkingLevel };
					if (chat.wiki) await chat.wikiSelection(model);
					else await chat.request({ kind: "model", model });
					await chat.refresh(); return;
				}
				case "cycle_model": case "cycle_thinking": {
					if (msg.conversationId !== this.conversationId || this.paused() || this.navigating || chat.busy) throw Error("Action unavailable");
					await chat.request({ kind: msg.type === "cycle_model" ? "cycleModel" : "cycleThinking" });
					await chat.refresh(); return;
				}
				case "set_thinking": await chat.request({ kind: "thinking", level: msg.level }); await chat.refresh(); return;
				case "get_cache_warming": await chat.refresh(); return;
				case "set_cache_warming": {
					if (this.paused() || !["off", "streaming", "idle"].includes(msg.mode)) throw Error("Cache warming unavailable");
					await chat.request({ kind: "settings", cacheWarming: msg.mode });
					await chat.refresh(); return;
				}
				case "new_chat": {
					// Binding can assign a file before it has read history. Let a
					// potentially blank chat finish that check without holding the
					// navigation lock. A later project switch takes precedence.
					if (chat.initializing && !chat.identity.count && !chat.running) {
						await chat.initializing;
						if (this.disposed || this.active !== chat) return;
					}
					if (chat.reusableBlank) { this.flushSnapshot(true); return; }
					workers.check(this.clientId);
					const blank = [...this.chats.values()].find(c => c.identity.cwd === this.cwd && c.reusableBlank);
					await this.select(blank?.identity ?? this.create(this.cwd)); return;
				}
				case "switch_conversation": case "switch_session": {
					const target = msg.type === "switch_conversation" ? this.identities.get(msg.id) : this.resolveSession(msg.path);
					if (!target) throw Error("Unknown Pi conversation");
					await this.select(target); return;
				}
				case "set_cwd": {
					const cwd = projectRootKey(msg.path) && resolve(msg.path);
					try {
						if (!cwd) {
							// Preserve the stat diagnostic that lets the UI offer a folder
							// picker for ENOENT. Other errors stay distinct.
							try { statSync(resolve(msg.path)); }
							catch (error) { throw Error("切换工作目录失败：" + (error as Error).message); }
							throw Error("Workspace unavailable");
						}
						const existing = this.selected(cwd);
						if (projectRootKey(this.cwd) !== projectRootKey(cwd)) await this.select(existing ?? this.create(cwd), true);
						if (msg.requestId) this.emit({ type: "cwd_result", requestId: msg.requestId, ok: true, cwd });
					} catch (error) { if (msg.requestId) this.emit({ type: "cwd_result", requestId: msg.requestId, ok: false, cwd: this.cwd, error: (error as Error).message }); throw error; }
					return;
				}
				case "list_projects": this.projects(); return;
				case "list_sessions": this.sessions(); return;
				case "remove_project": this.store.removeProject(this.clientId, msg.path); this.projects(); return;
				case "browse_dirs": await browseDirs(msg.path, m => this.emit(m)); return;
				case "search_files": await this.files.searchFiles(msg.query, msg.reqId); return;
				case "search_content": this.search.search(this.cwd, msg.reqId, msg); return;
				case "list_files": await this.files.listFiles(msg.path); return;
				case "read_file": await this.files.readFile(msg.path, msg); return;
				case "write_file": await this.files.writeFile(msg.path, msg.text, msg); return;
				case "check_conversation_files": this.emit({ type: "conversation_files_checked", cwd: msg.cwd, reqId: msg.reqId, paths: this.cwd === msg.cwd ? existingConversationFiles(this.cwd, msg.paths) : [] }); return;
				case "complete_path": await this.files.completePath(msg.path); return;
				case "get_git_branch": await this.files.gitBranch(); return;
				case "scm_status": case "scm_history": await this.files.scmQuery(msg.type === "scm_status" ? "status" : "history", msg.reqId); return;
				case "scm_commit": await this.files.scmQuery("commit", msg.reqId, msg); return;
				case "scm_filediff": await this.files.scmQuery("filediff", msg.reqId, msg); return;
				case "scm_diff": await this.files.scmQuery("diff", msg.reqId, msg); return;
				case "list_commands": this.emit({ type: "commands", cwd: this.cwd, ...await loadCommands(this.cwd) }); return;
				case "save_commands": { const r = await saveCommandsFile(this.cwd, msg.commands); if (r.error) throw Error(r.error); this.emit({ type: "commands", cwd: this.cwd, ...await loadCommands(this.cwd) }); return; }
				case "set_settings": case "get_settings": {
					if (msg.type === "set_settings") this.store.saveSettings(this.clientId, msg);
					const prefs = this.store.getSettings(this.clientId);
					// Preferences remain available for cold history and during startup.
					// A system prompt belongs only to the worker that produced it.
					const runtimeId = chat.isOpen && !chat.wiki ? chat.state.runtime?.runtimeId : undefined;
					const effectiveSystemPrompt = runtimeId ? await chat.request<string>({ kind: "systemPrompt" }) : "";
					if (chat !== this.active || runtimeId && runtimeId !== chat.state.runtime?.runtimeId) return;
					this.emit({ type: "settings_state", settings: { ...prefs, disabledPlugins: prefs.disabledPlugins ?? [], runtimeId, effectiveSystemPrompt } });
					return;
				}
				case "terminal_create": case "terminal_input": case "terminal_resize": case "terminal_kill": case "terminal_rename": case "terminal_replay": case "run_command": {
					const key = projectRootKey(msg.workspaceId ?? this.cwd);
					if (!key || key !== projectRootKey(this.cwd) && !this.terminalRegistry.has(key) && ![...this.identities.values()].some(c => projectRootKey(c.cwd) === key)) throw Error("Terminal workspace unavailable");
					if (msg.type === "terminal_create") this.terminalRegistry.ensure(key).create(msg.terminalId, msg.cwd, msg.cols, msg.rows, key);
					else if (msg.type === "run_command") this.terminalRegistry.ensure(key).runCommand(msg.terminalId, msg.command, msg.cols, msg.rows, key);
					else {
						const manager = this.terminalRegistry.get(key);
						if (msg.type === "terminal_input") manager?.input(msg.terminalId, msg.data);
						if (msg.type === "terminal_resize") manager?.resize(msg.terminalId, msg.cols, msg.rows);
						if (msg.type === "terminal_kill") { manager?.kill(msg.terminalId); this.terminalRegistry.reap(); }
						if (msg.type === "terminal_rename") manager?.rename(msg.terminalId, msg.title);
						if (msg.type === "terminal_replay") {
							const item = manager?.replay().find(t => t.terminalId === msg.terminalId);
							if (item) this.emit({ type: "terminal_output", workspaceId: key, ...item, reset: true });
						}
					}
					return;
				}
				default: throw Error("Unsupported Pi workbench operation: " + msg.type);
			}
		} catch (error) { this.report(chat, error); }
	}
	jobOutput(id: string) {
		if (this.activeIsWiki || !this.active.state.activity?.jobs?.some(job => job.id === id) ||
			!this.index.jobs.owns(this.clientId, this.conversationId, id)) throw Error("Unknown job");
		return readJobOutput(this.store.dataDir, id);
	}

	toolOutput(conversationId: string, toolCallId: string, resultId?: string) {
		if (conversationId !== this.conversationId) throw Error("Unknown conversation");
		return nativeToolText(this.active, toolCallId, resultId);
	}

	private monitorOptions(conversationId: string) {
		if (conversationId !== this.conversationId) throw Error("Unknown conversation");
		const identity = this.active.identity;
		const permissions = this.active.state.runtime?.permissions;
		return {
			conversationId: identity.id,
			sessionId: identity.id,
			sessionFile: identity.file,
			sessionDir: identity.wiki ? assistantPaths(this.store.dataDir, "wiki", identity.owner, identity.id).dir : undefined,
			cwd: identity.cwd,
			policy: {
				...(identity.wiki && this.active.wiki ? { restrictedAllowedTools: new Set(this.active.wiki.tools.map(t => t.name)) } : {}),
				remoteAssociated: !!(this.remotePrincipal && remoteAssociation(this.remotePrincipal)),
				browserAllowed: !!permissions?.browserGlobal,
				desktopAllowed: !!permissions?.desktop,
			},
		};
	}

	requestMonitor(conversationId: string, sinceSeq?: number): RequestMonitorSnapshot {
		const snapshot = this.telemetry.snapshot({ ...this.monitorOptions(conversationId), sinceSeq });
		const planChain = this.planChain();
		return planChain.length ? { ...snapshot, planChain } : snapshot;
	}

	/** Fresh Context drops the planning requests from this conversation; summarize them from its folded ancestors. */
	private planChain(): RequestMonitorPlanStage[] {
		const stages: RequestMonitorPlanStage[] = [];
		let current = this.active.identity;
		const seen = new Set([current.id]);
		while (current.planParent && stages.length < 16) {
			const old = this.identities.get(current.planParent);
			if (!old?.file || old.foldedUnder !== current.id || seen.has(old.id) || old.cwd !== this.active.identity.cwd) break;
			let stage = this.planStages.get(old.id);
			if (!stage) {
				const { summary, alerts } = this.telemetry.snapshot({ conversationId: old.id, sessionId: old.id, sessionFile: old.file, cwd: old.cwd });
				stage = { conversationId: old.id, summary, alertCount: alerts.length };
				// Folded planning conversations are frozen, so their summary never changes.
				if (this.planStages.size >= 64) this.planStages.clear();
				this.planStages.set(old.id, stage);
			}
			stages.unshift(stage);
			seen.add(old.id);
			current = old;
		}
		return stages;
	}

	async requestDetail(conversationId: string, seq: number) {
		const opts = this.monitorOptions(conversationId);
		const detail = this.telemetry.detail(opts, seq);
		if (!detail) return null;
		if (detail.record.hasPayloadPreview && detail.record.localSeq && detail.record.runtimeId === this.active.state.runtime?.runtimeId) {
			const preview = await this.active.requestPayloadPreview(detail.record.localSeq);
			if (preview !== undefined) detail.payloadPreview = preview;
		}
		return detail;
	}

	clearRequestMonitor(conversationId: string) {
		if (conversationId !== this.conversationId) throw Error("Unknown conversation");
		this.telemetry.clear(conversationId);
	}

	exportRequestMonitor(conversationId: string) {
		return buildSanitizedExport(this.requestMonitor(conversationId));
	}

	get remotePrincipal() { return !this.navigating ? this.active.remotePrincipal : undefined; }
	syncRemoteTool(active: boolean) { return !this.navigating ? this.active.syncRemoteTool(active) : Promise.resolve(); }
	get hostId() { return this.active.state.runtime?.hostId; }
	get activeIsWiki() { return !!this.active.identity.wiki; }
	get activeDocument() { return this.active.identity.documentPath; }
	get running() { return this.active.running; }

	async wikiRequest(request: Record<string, unknown>) {
		const { action, path, id, title } = request;
		const current = this.active.identity, cwd = current.cwd;
		const rows = this.index.wiki(cwd);
		if (action === "chat-list") return rows.filter(c => c.count && (!path || path === c.documentPath)).map(c => ({ id: c.id, title: c.title ?? "Wiki", updated: c.updated, documentPath: c.documentPath, references: c.references ?? [] }));
		if (request.conversationId !== this.conversationId || !this.activeIsWiki || this.paused() || this.navigating) throw Error("Wiki conversation unavailable");
		const context = () => ({ conversationId: this.conversationId, sessionId: this.conversationId, documentPath: this.active.identity.documentPath, references: this.active.identity.references ?? [], isStreaming: this.active.running });
		if (action === "chat-context") { this.flushSnapshot(true); return context(); }
		// The document may open while the Pi worker initializes. Admissions
		// and native runs still exclude competing Wiki mutations.
		if (this.wikiOperation || this.active.running) throw Error("Wait for the current Wiki operation");
		this.wikiOperation = true;
		try {
			const document = path ? wikiResourcePath(cwd, path) : undefined;
			if (action === "chat-references" || action === "chat-validate-references") {
				if (!Array.isArray(request.references) || request.references.length > 100) throw Error("Invalid Wiki references");
				const references = [...new Set(request.references.map(p => wikiResourcePath(cwd, p)))];
				if (action === "chat-references") { current.references = references; this.index.save(current); this.save(); }
				return { sessionId: current.id, references };
			}
			const target = action === "chat-document"
				? (rows.find(c => !!document && c.documentPath === document && c.count > 0) ?? rows.find(c => !!document && c.documentPath === document && c.owner === this.clientId))
				: action === "chat-resume" ? rows.find(c => c.count) : rows.find(c => c.id === id);
			if (["chat-open","chat-delete","chat-rename"].includes(String(action)) && (!target || document && document !== target.documentPath)) throw Error("Wiki conversation unavailable");
			if (action === "chat-rename") {
				if (typeof title !== "string" || !title.trim() || title.length > 120) throw Error("Invalid Wiki title");
				const selected = this.identities.get(target!.id) ?? target!;
				if (selected.owner !== this.clientId) throw Error("Open the Wiki conversation before renaming it");
				selected.title = title.trim(); this.index.save(selected); this.save(); return { ok: true };
			}
			if (action === "chat-delete") {
				if (!target || this.chats.get(target.id)?.busy) throw Error("Wiki conversation busy");
				await this.releaseOwner?.(target.id);
				const deletingActive = current.id === target.id;
				if (deletingActive) await this.select(this.create(cwd));
				await this.retiring.get(target.id);
				await this.chats.get(target.id)?.close(); this.chats.delete(target.id);
				const lock = acquireSessionOwnership(join(this.store.dataDir, "pi"), target.id);
				try {
					const paths = assistantPaths(this.store.dataDir, "wiki", target.owner, target.id);
					if (target.file && existsSync(target.file)) {
						readSession(target.file, cwd, target.id, paths.dir);
						rmSync(target.file);
					}
					this.index.remove(target);
					cleanupConversationArtifacts(this.store.dataDir, target.id, this.telemetry);
					this.identities.delete(target.id); this.save();
				} finally { lock.release(); }
				if (deletingActive && document) { this.active.identity.documentPath = document; this.active.identity.updated = Date.now(); this.index.save(this.active.identity); this.save(); }
				return context();
			} else if (["chat-document","chat-resume","chat-open","chat-new","new-conversation"].includes(String(action))) {
				if (target && target.id !== current.id) {
					await this.releaseOwner?.(target.id);
					const identity = this.index.takeWiki(target, this.clientId);
					if (identity.wikiUsesChatModel && this.wikiModel) {
						identity.model = { provider: this.wikiModel.provider, modelId: this.wikiModel.id };
					}
					this.identities.set(identity.id, identity);
					await this.select(identity, action === "chat-document" && !target.count);
				} else if (action === "new-conversation" || action === "chat-new" || action === "chat-document" && !target && (current.count || current.documentPath)) await this.select(this.create(cwd), true);
			} else throw Error("Unknown Wiki action");
			if (document) this.active.identity.documentPath = document;
			this.active.identity.updated = Date.now(); this.index.save(this.active.identity); this.save(); return context();
		} finally { this.wikiOperation = false; }
	}

	async close() {
		this.disposed = true;
		this.auth?.cancel();
		this.modelTest?.controller.abort();
		clearTimeout(this.timer);
		try {
			this.save();
		} finally {
			this.search.cancel(); this.files.unwatchDir(); this.files.unwatchGit(); this.terminalRegistry.closeAll();
			// Always release session locks, even on a failed save or export cleanup.
			const results = await Promise.allSettled([
				this.downloads.close(), ...this.retiring.values(), ...[...this.chats.values()].map(chat => chat.close()),
			]);
			this.index.close();
			const failed = results.find(result => result.status === "rejected");
			if (failed) throw failed.reason;
		}
	}
}
