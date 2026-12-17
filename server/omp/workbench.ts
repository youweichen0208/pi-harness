import { lastConversationTarget, localDirectory, messageText, previewLocalFile } from "./session-preview.js";
import { lookupCommand } from "./command-catalog.js";
import { readMessageAudio, restoreQueue } from "./message-audio.js";
import { checkUpdate } from "../app-version.js";
import { readTree } from "./tree.js";
import { configuredProviders, configureOmpModel } from "./model-config.js";
import { testOmpModel } from "./model-test.js";
import { initialOmpProfile, resolveChatProfile } from "./managed-session.js";
import type { ChatModelSource } from "./shared-model.js";
import { OmpDownloads, nativeToolText } from "./downloads.js";
import { SnapshotTimings } from "../snapshot-timings.js";
import type { PluginToolEvent } from "../plugins.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildAttachmentMessages } from "../attachments.js";
import { ClientStateStore, mergeProjectSummaries } from "../client-state.js";
import { isClientEvictable } from "../client-eviction.js";
import { validateEditorSnapshots } from "../editor-snapshot.js";
import { CodeSearch } from "../code-search.js";
import { browseDirs } from "../dir-browser.js";
import { FilesService, existingConversationFiles } from "../files-service.js";
import { writeFileAtomic } from "../private-file.js";
import { promptReceiptsFor } from "../prompt-receipts.js";
import type { ClientMessage, ServerMessage, UiState } from "../protocol.js";
import { projectRootKey, TerminalRegistry } from "../terminal-registry.js";
import { loadCommands, saveCommandsFile } from "../terminals.js";
import { composeOmpPrompt, resolveOmpAttachments } from "./attachments.js";
import { OmpChat, type ChatIdentity } from "./chat.js";
import { OmpCommandRejectedError } from "./transport.js";
import { WikiCatalog } from "./wiki-catalog.js";
import { wikiResourcePath } from "./wiki.js";
import { WikiService } from "../wiki-service.js";
import { acquireSessionOwnership } from "./ownership.js";
import { isRecord } from "./framing.js";

type Sink = (message: ServerMessage) => void;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Classify before opening attachments or changing the session tree. Native
// commands (including extension aliases) take precedence over UI shortcuts.
function routeInput(chat: OmpChat, text: string) {
	const input = text.trim();
	const slash = !chat.identity.wiki ? /^\/([^\s]+)/u.exec(input)?.[1] : undefined;
	const command = slash ? lookupCommand(chat.commands, slash) : undefined;
	const name = command?.canonical ?? command?.name;
	const args = command ? input.slice(command.name.length + 1).replace(/^[:\s]+/, "") : "";
	let action: "export" | "btw" | "tree" | "fork" | "hub" | "goal" | "queue" | "clear" | "interactive" | undefined;
	if (slash) {
		if (/^\/session[\s:]\s*delete(?:\s|$)/i.test(input)) throw Error("Use the workbench conversation picker for session transitions");
		if (!command && /^\/(?:live|dictation)(?:[\s:]|$)/i.test(input)) throw Error("Use the desktop microphone control to start voice input");
		if (command?.route) {
			const blocked = command.unavailable ?? command.subcommands?.find(s => s.name === args.split(/\s/, 1)[0])?.unavailable;
			if (blocked) throw Error(blocked === "private" ? "This operation needs a private terminal input" : "This operation requires an interactive terminal");
			if (command.route === "interactive") action = "interactive";
			else if (name === "btw" || name === "queue" || name === "goal") action = name;
			else if (!args && (name === "tree" || name === "fork" || name === "hub" || name === "clear")) action = name;
			else throw Error("Use the workbench action for /" + name);
		} else if (command?.source === "builtin" && name === "modelpreset" && (!args || chat.interactive)) {
			// RPC lists the saved names. The native interactive command opens the selector.
			action = "interactive";
		} else if (/^\/export(?:[\s:]|$)/.test(input)) action = "export";
		else if (!command && /^\/(?:new|resume|branch|fork)(?:\s|$)/i.test(input)) throw Error("Use the workbench conversation picker or session tree for session transitions");
	}
	// Templates can be executable even when omitted from command discovery.
	const template = !!slash && !slash.startsWith("skill:") && (!command || command.source === "prompt");
	const retain = !!action || command?.source === "extension" || command?.source === "builtin";
	return { input, command, action, template, retain, args, name };
}

export class OmpWorkbench {
	readonly downloads: OmpDownloads;
	readonly timings = new SnapshotTimings();
	private sinks = new Set<Sink>();
	private identities = new Map<string, ChatIdentity>();
	private chats = new Map<string, OmpChat>();
	private retiring = new Map<string, Promise<void>>();
	private active!: OmpChat;
	private disposed = false;
	private modelTest?: { source: Sink; controller: AbortController };
	private staleCatalogs = new WeakSet<OmpChat>();
	onSharedModelsSaved?: () => void;
	private revision = 0;
	private base?: { id: string; rev: number; count: number; first?: UiState["messages"][number]; hadError: boolean };
	private timer?: ReturnType<typeof setTimeout>;
	private file: string;
	private dirty = false;
	private idleSince = 0;
	private navigating = false;
	private switchingDir = false;
	private wikiOperation = false;
	private recalled = new Map<string, Extract<ServerMessage, { type: "queue_recalled" }>>();
	private wikiCatalog: WikiCatalog;
	private terminalRegistry = new TerminalRegistry(key => msg => {
		if (msg.type === "terminal_list" || msg.type === "terminal_output" || msg.type === "terminal_exit") {
			if (projectRootKey(this.cwd) === key) this.emit({ ...msg, workspaceId: key });
		} else this.emit(msg);
	});
	private search = new CodeSearch(msg => this.emit(msg));
	private files = new FilesService({ emit: msg => this.emit(msg), isDisposed: () => this.disposed, getCwd: () => this.cwd, getActiveCwd: () => this.cwd });
	constructor(readonly clientId: string, cwd: string, private store: ClientStateStore, private paused: () => boolean, private sharedWiki: WikiService, readonly wikiWindow = false, private toolEvent?: (event: PluginToolEvent) => void, private cwdChanged?: (cwd: string) => void, private projectAuthorized?: (id: string, path: string) => boolean, private releaseOwner?: (sessionId: string) => Promise<void>, private reclaimWorkspace?: (workspace: string) => Promise<void>, private wikiModel?: ChatModelSource) {
		this.downloads = new OmpDownloads(join(store.dataDir, "omp", "exports"));
		this.wikiCatalog = new WikiCatalog(join(store.dataDir, "omp"));
		this.file = join(store.dataDir, "omp", "clients", createHash("sha256").update(clientId).digest("hex") + ".json");
		let active: ChatIdentity | undefined;
		if (existsSync(this.file)) {
			const saved = JSON.parse(readFileSync(this.file, "utf8"));
			if (saved.version !== 1 || !Array.isArray(saved.chats)) throw Error("Invalid OMP conversation index");
			for (const item of saved.chats) {
				if (!uuid.test(item.id) || item.nativeId !== undefined && !uuid.test(item.nativeId) || item.storageId !== undefined && !uuid.test(item.storageId) || item.owner !== clientId || typeof item.cwd !== "string") throw Error("Invalid OMP conversation identity");
				if (item.planOrigins !== undefined && (!Array.isArray(item.planOrigins) || item.planOrigins.some((origin: unknown) =>
					!isRecord(origin) || typeof origin.id !== "string" || !uuid.test(origin.id) || typeof origin.file !== "string" ||
					typeof origin.leaf !== "string" || !origin.leaf))) throw Error("Invalid OMP plan history");
				this.identities.set(item.id, item);
			}
			active = this.identities.get(saved.active);
		}
		const candidate = wikiWindow ? cwd : store.get(clientId).lastCwd || cwd;
		const initial = projectRootKey(candidate) ? resolve(candidate) : projectRootKey(cwd) ? resolve(cwd) : null;
		if (!initial) throw Error("Workspace unavailable");
		if (active && (!!active.wiki !== wikiWindow || wikiWindow && active.cwd !== initial)) active = undefined;
		this.active = this.chat(active ?? this.create(initial));
		this.save();
	}
	get cwd() { return this.active.identity.cwd; }
	get conversationId() { return this.active.identity.id; }
	get chatModelSource(): ChatModelSource | undefined {
		const { model, omp, wiki } = this.active.state;
		if (this.wikiWindow || wiki || this.navigating || !omp?.ready || !omp.profile || !model) return;
		return { profile: omp.profile, provider: model.provider, id: model.id, available: this.active.models };
	}
	get switchingWorkspace() { return this.switchingDir; }
	get activeCount() { return [...this.chats.values()].filter(chat => chat.busy).length; }
	get queuedCount() { return [...this.chats.values()].reduce((count, {state}) => count + state.queue.steering.length + state.queue.followUp.length, 0); }
	get busy() { return this.navigating || [...this.chats.values()].some(c => c.busy); }
	evictable(now: number, idleMs: number) {
		return isClientEvictable({
			socketCount: this.sinks.size, idleSince: this.idleSince,
			streamingConversations: this.activeCount, queuedMessages: this.queuedCount + this.recalled.size,
			liveTerminals: this.terminalRegistry.liveCount(), switchingWorkspace: this.navigating || this.wikiOperation,
			disposed: this.disposed,
		}, now, idleMs);
	}
	private create(cwd: string) {
		const now = Date.now();
		const identity: ChatIdentity = { id: randomUUID(), wiki: this.wikiWindow, owner: this.clientId, created: now, updated: now, count: 0, cwd };
		this.identities.set(identity.id, identity); return identity;
	}
	private chat(identity: ChatIdentity) {
		const previous = this.chats.get(identity.id); if (previous) return previous;
		const chat = new OmpChat(identity, this.store.dataDir, msg => this.emit(msg), (save, checkpoint) => {
			if (this.disposed) return;
			if (save) { identity.updated = Date.now(); this.dirty = true; if (identity.wiki) this.wikiCatalog.save(identity); }
			if (checkpoint && this.active?.identity.id === identity.id) {
				clearTimeout(this.timer);
				this.timer = undefined;
				this.flushSnapshot();
			} else this.timer ??= setTimeout(() => { this.timer = undefined; this.flushSnapshot(); }, 60);
		}, this.sharedWiki, () => this.active?.identity.id === identity.id, this.wikiModel);
		this.chats.set(identity.id, chat); return chat;
	}
	/** Removing a chat from the picker is synchronous. Its session lock is
	 * released later, after OMP finishes shutdown and drains stdout. */
	private retire(chat: OmpChat) {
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
		writeFileAtomic(this.file, JSON.stringify({ version: 1, active: this.conversationId, chats: [...this.identities.values()] }));
		this.dirty = false;
	}
	private emit(message: ServerMessage) {
		if (this.disposed) return;
		if (message.type === "tool_status") this.toolEvent?.({ phase: message.running ? "start" : "end", toolName: message.toolName, conversationId: message.conversationId, isError: message.isError });
		for (const sink of this.sinks) sink(message);
	}
	attach(sink: Sink) {
		this.sinks.add(sink); this.idleSince = 0; this.flushSnapshot(true);
		this.active.replayDialogs(sink); for (const message of this.recalled.values()) sink(message); this.terminals();
	}
	detach(sink: Sink) {
		if (!this.sinks.delete(sink)) return;
		if (this.modelTest?.source === sink) this.modelTest.controller.abort();
		this.active.audio.release(sink);
		if (!this.sinks.size) this.idleSince = Date.now();
	}
	async releaseDisconnectedChat(sessionId: string): Promise<boolean> {
		if (this.sinks.size || this.terminalRegistry.liveCount()) return false;
		const closing = this.retiring.get(sessionId);
		if (closing) { await closing; return true; }
		const chat = this.chats.get(sessionId);
		if (!chat || chat.running) return false;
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
			if (chat.isOpen || chat.state.omp?.needsModel) this.staleCatalogs.add(chat);
		}
		if (refreshActive && this.sinks.size && !this.busy && !this.wikiOperation && !this.paused() && !this.disposed)
			void this.initialize().catch(() => this.emit({ type: "notice", level: "error", text: "Could not refresh OMP models" }));
	}
	private async openWithCatalog(chat: OmpChat) {
		if (!chat.busy && this.staleCatalogs.delete(chat)) await chat.reload(true);
		else await chat.open();
	}
	async initialize() {
		const closing = this.retiring.get(this.conversationId);
		if (closing) await closing;
		if (this.disposed) return;
		const chat = this.active;
		if (this.wikiWindow) await this.reclaimWorkspace?.(chat.identity.cwd);
		try { await this.openWithCatalog(chat); } catch (error) { chat.state.errorMessage = (error as Error).message; }
		if (this.disposed || this.active !== chat) return;
		this.catalogs(); this.flushSnapshot(true);
	}
	private catalogs() {
		this.emit({ type: "models", accounts: this.active.accounts, models: this.active.models.map(({ provider, id, name, reasoning, vision, audio }) => ({ id: provider + "/" + id, provider, name, reasoning, vision, audio })) });
		this.emit({ type: "slash_commands", commands: this.active.commands });
		this.sessions(); this.projects();
	}
	private projects() {
		const state = this.store.get(this.clientId);
		const groups = new Map<string, { path: string; lastUsed: number; firstAdded: number; conversationCount: number }>();
		for (const item of this.identities.values()) {
			const group = groups.get(item.cwd) ?? { path: item.cwd, lastUsed: 0, firstAdded: item.created, conversationCount: 0 };
			group.lastUsed = Math.max(group.lastUsed, item.updated); group.firstAdded = Math.min(group.firstAdded, item.created); group.conversationCount++;
			groups.set(item.cwd, group);
		}
		this.emit({ type: "projects", projects: mergeProjectSummaries(state.projects, [...groups.values()], new Set(state.removedProjects)) });
	}
	private sessions() {
		this.emit({ type: "sessions", cwd: this.cwd, sessions: [...this.identities.values()].filter(c => c.cwd === this.cwd && c.count).sort((a,b) => b.created - a.created).map(c => ({
			path: c.file ?? c.id, name: c.title, firstMessage: c.title ?? "", messageCount: c.count, modified: c.updated, created: c.created, source: "web",
		})) });
	}
	flushSnapshot(force = false) {
		if (this.disposed) return;
		if (this.dirty) this.save();
		const state = this.active.state;
		const { messages, ...light } = state;
		const rev = ++this.revision;
		const before = this.base;
		// An omitted optional field survives a delta merge. Clear a previous
		// provider error with a full frame before streaming the next answer.
		if (!force && before?.id === this.conversationId && !(before.hadError && !state.errorMessage) && before.first === messages[0] && before.count <= messages.length)
			this.emit({ type: "snapshot_delta", conversationId: this.conversationId, rev, baseRev: before.rev, appended: messages.slice(before.count), state: { ...light, rev, version: rev } });
		else this.emit({ type: "snapshot", state: { ...state, rev, version: rev, messages: [...messages] } });
		this.base = { id: this.conversationId, rev, count: messages.length, first: messages[0], hadError: !!state.errorMessage };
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
		if (this.paused() || this.navigating) throw Error("Conversation navigation unavailable");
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
			if (!this.chats.has(identity.id) && this.chats.size >= 8) {
				const idle = [...this.chats.values()].find(c => c !== this.active && !c.busy && !c.state.queue.steering.length && !c.state.queue.followUp.length);
				if (!idle) throw Error("OMP conversation process limit reached");
				await this.retire(idle);
			}
			const previous = this.active;
			const target = this.chat(identity);
			if (!openInBackground) await this.openWithCatalog(target);
			if (this.disposed) throw Error("Client disconnected");
			if (this.active !== target) this.active.audio.release();
			this.active = target;
			if (previous !== target) void this.downloads.discardPending().catch(error => console.warn("OMP export cleanup failed", error));
			if (this.wikiWindow && previous !== target && !previous.running) {
				const wait = !openInBackground || !previous.busy;
				const release = this.retire(previous).catch(() => {});
				if (wait) await release;
			}
			if (!this.wikiWindow) { this.store.remember(this.clientId, identity.cwd); this.cwdChanged?.(identity.cwd); }
			// The client clears the previous workspace's tabs and sessions on
			// snapshot. Its new lists and replay must follow that boundary.
			this.save(); this.flushSnapshot(true); this.terminals(); this.catalogs();
			if (openInBackground) void this.initialize();
		} finally { this.navigating = false; this.switchingDir = false; }
	}
	private async forkChat(chat: OmpChat, entryId?: string, position?: "at" | "before") {
		const { destination, editorText } = await chat.fork(entryId, position);
		// A native fork owns its own transcript. In particular deleting it must
		// never remove the parent's planning history or reuse its writer lock.
		const next: ChatIdentity = { ...chat.identity, ...destination, nativeId: undefined, planOrigins: undefined,
			resumePlan: undefined, reopenReview: undefined, created: Date.now(), updated: Date.now() };
		this.identities.set(next.id, next);
		this.save();
		if (this.active !== chat) throw Error("Conversation changed");
		await this.select(next);
		if (this.active.identity.id !== next.id || this.disposed) throw Error("Conversation changed");
		return { target: this.active, editorText };
	}
	async prompt(msg: Extract<ClientMessage, { type: "prompt" }>) {
		const chat = this.active, id = msg.requestId ?? randomUUID(), target = { cwd: this.cwd, conversationId: this.conversationId, sessionId: this.conversationId };
		const receipts = promptReceiptsFor(join(this.store.dataDir, "omp"));
		const prior = receipts.begin(this.clientId, id, { text: msg.text, operation: msg.operation, excludeFromContext: msg.excludeFromContext, attachments: msg.attachments, queue: msg.queue, target: msg.target, wikiProject: msg.wikiProject }, target);
		if (prior) { this.emit(prior); return prior.ok; }
		let dispatched = false, wikiAdmission = false, sourceSelected = false;
		try {
			const check = chat.checkpoint();
			if (this.paused()) throw Error("Service quiesced");
			if (this.navigating || this.wikiOperation || msg.target && (target.cwd !== msg.target.cwd || target.sessionId !== msg.target.sessionId || target.conversationId !== msg.target.conversationId)) throw Error("Conversation changed");
			const op = msg.operation;
			if (op !== undefined && (!["resume", "bash", "abort_and_prompt"].includes(op) || !msg.target || !msg.requestId ||
				this.wikiWindow || chat.identity.wiki || msg.wikiProject || msg.queue)) throw Error("Invalid native input");
			if (msg.excludeFromContext !== undefined && (op !== "bash" || typeof msg.excludeFromContext !== "boolean")) throw Error("Invalid Bash context selection");
			if (typeof msg.text !== "string" || op !== "resume" && !msg.text.trim() && !msg.attachments?.length) throw Error("Empty prompt");
			if ((op === "resume" || op === "bash") && msg.attachments?.length) throw Error("Native control does not take attachments");
			if (op === "bash" && (msg.text.includes("\0") || msg.text.length > 16000)) throw Error("Invalid Bash command");
			if (op === "abort_and_prompt" && /^[!/]/.test(msg.text.trimStart())) throw Error("Replace with an ordinary message");
			if (chat.identity.wiki) { this.wikiOperation = true; wikiAdmission = true; }
			await chat.open(); check();
			if (chat.state.omp?.tui) throw Error("This conversation is open in OMP TUI");
			if (!chat.isOpen) throw Error("OMP model configuration required");
			if (this.active !== chat || this.paused() || this.navigating) throw Error("Conversation changed");
			if (chat.state.omp?.bashRunning) throw Error("A Bash command is still running");
			if (op === "bash" || op === "resume") {
				if (op === "resume" && msg.text !== "" && !chat.state.omp?.continueShortcuts?.includes(msg.text)) throw Error("Continue shortcut changed");
				if (op === "bash" && chat.busy) throw Error("Wait for the conversation to settle");
				dispatched = true;
				if (op === "bash") await chat.bash(msg.text, msg.excludeFromContext ?? true);
				else await chat.submit("", [], false, "resume");
				this.emit(receipts.finish(this.clientId, { type: "prompt_result", requestId: id, conversationId: target.conversationId,
					sessionId: target.sessionId, commandExecuted: true, ok: true }));
				return true;
			}
			const { input, command, action, template, retain, args, name } = routeInput(chat, msg.text);
			const pending = retain ? undefined : msg.attachments;
			validateEditorSnapshots(target.cwd, pending);
			if (chat.identity.wiki) {
				if (chat.busy) throw Error("Wait for the Wiki session to settle");
				const project = msg.wikiProject;
				const authorized = () => !!project && typeof project.workspaceId === "string" && typeof project.path === "string" && this.active === chat && !!this.projectAuthorized?.(project.workspaceId, project.path);
				if (project && !authorized()) throw Error("Wiki project unavailable");
				await chat.wikiSource(project?.path, authorized);
				sourceSelected = !!project;
			}
			if (chat.identity.wiki) for (const a of pending ?? []) {
				if (!a.imageData && !a.fileData && !a.nativeRef && !a.editorSnapshot && a.path) wikiResourcePath(target.cwd, a.path);
			}
			const attachments = await resolveOmpAttachments(chat, pending);
			const asides = await buildAttachmentMessages({ cwd: target.cwd, clientId: this.clientId, emit: m => this.emit(m) }, attachments);
			const { message, images } = composeOmpPrompt(msg.text, asides, template);
			check();
			if (this.active !== chat || this.paused() || this.navigating) throw Error("Conversation changed");
			let local: boolean;
			if (action === "interactive" || chat.interactive && action === "btw") {
				await chat.interactiveCommand(name!, args, () => { check(); dispatched = true; });
				local = true;
			} else if (action === "hub") {
				this.emit({ type: "omp_activity_open", conversationId: target.conversationId, section: "agents" });
				local = true;
			} else if (action === "clear") {
				if (chat.busy) throw Error("Wait for this conversation to settle");
				await chat.activityAction({ type: "omp_activity", action: "clear_context", conversationId: target.conversationId });
				local = true;
			} else if (action === "goal") {
				const [verb, ...rest] = args.split(/\s+/);
				if (!args || verb === "show" || verb === "pause" || verb === "resume" || verb === "drop") {
					if (rest.length) throw Error("Unexpected goal arguments");
					const op = verb === "pause" || verb === "resume" || verb === "drop" ? verb : "get";
					await chat.goalAction({ type: "omp_goal", conversationId: target.conversationId, op });
					this.emit({ type: "omp_activity_open", conversationId: target.conversationId, section: "goal" });
				} else {
					// Native /goal starts the initial task as well as recording its objective.
					await chat.interactiveCommand("goal", args, () => { check(); dispatched = true; });
				}
				local = true;
			} else if (action === "queue") {
				if (!args || /^[!/]/.test(args)) throw Error("Use /queue <message>");
				dispatched = true;
				await chat.submit(args, [], true);
				local = true;
			} else if (action === "btw") {
				const question = args;
				if (question) await chat.activityAction({ type: "omp_activity", action: "btw", conversationId: target.conversationId, text: question });
				this.emit({ type: "omp_activity_open", conversationId: target.conversationId, section: "questions" }); local = true;
			} else if (action === "export") {
				// Browser exports must stay scoped and redacted. HTML is produced by OMP.
				const match = /^\/export(?:[\s:]+(html|jsonl))?$/.exec(input);
				if (!match) throw Error("Use /export html or /export jsonl");
				this.emit(await this.downloads.prepare(chat, match[1] === "jsonl" ? "jsonl" : "html", () => !this.disposed && this.active === chat));
				local = true;
			} else if (action === "tree" || action === "fork") {
				this.emit({ type: "tree_open", conversationId: chat.identity.id, mode: action }); local = true;
			} else {
				if (op === "abort_and_prompt" && !chat.state.isStreaming) throw Error("The active run has already ended");
				dispatched = true;
				local = await chat.submit(message, images, !!msg.queue, op);
			}
			this.emit(receipts.finish(this.clientId, { type: "prompt_result", requestId: id, conversationId: target.conversationId, sessionId: target.sessionId,
				ok: true, ...(local || retain && command?.source === "extension" ? { commandExecuted: true } : {}), ...(retain ? { attachmentsConsumed: false } : {}) }));
			return true;
		} catch (error) {
			const unknown = dispatched && !(error instanceof OmpCommandRejectedError);
			if (!unknown && sourceSelected) chat.revokeWikiSource();
			this.emit(receipts.finish(this.clientId, { type: "prompt_result", requestId: id, conversationId: target.conversationId, sessionId: target.sessionId, ok: false, receipt: unknown ? "unknown" : "rejected" }));
			throw error;
		} finally { if (wikiAdmission) this.wikiOperation = false; }
	}
	async handle(msg: ClientMessage, source?: Sink) {
		const chat = this.active;
		try {
			if (this.paused() && ["terminal_create","run_command","prompt","set_model","set_thinking","new_chat"].includes(msg.type) && msg.type !== "prompt") throw Error("Service paused");
			if ((msg.type === "set_model" || msg.type === "set_thinking" || msg.type === "set_cache_warming" || msg.type === "get_cache_warming")
				&& (this.navigating || msg.conversationId !== undefined && msg.conversationId !== this.conversationId)) throw Error("Conversation changed");
			switch (msg.type) {
				case "prompt": await this.prompt(msg); return;
				case "query_prompt_receipt": this.emit(promptReceiptsFor(join(this.store.dataDir, "omp")).query(this.clientId, msg.requestId)); return;
				case "abort": await chat.abort(); return;
				case "omp_interaction": {
					const { requestId, conversationId } = msg;
					const send = source ?? ((result: ServerMessage) => this.emit(result));
					try {
						if (this.paused() || this.navigating || this.wikiWindow || chat.identity.wiki || conversationId !== this.conversationId ||
							typeof requestId !== "string" || !uuid.test(requestId)) throw Error("OMP interaction unavailable");
						await chat.interact(msg);
						send({ type: "omp_interaction_result", requestId, conversationId, ok: true });
					} catch (error) {
						send({ type: "omp_interaction_result", requestId, conversationId, ok: false, error: (error as Error).message });
					}
					return;
				}
				case "omp_tui":
					if (msg.conversationId !== this.conversationId || this.wikiWindow || msg.action === "open" && this.paused()) throw Error("OMP TUI unavailable");
					await chat.tui(msg.action, msg.data, msg.cols, msg.rows);
					if (msg.action === "open" && this.active === chat) this.catalogs();
					return;
				case "omp_stream_settings":
					if (msg.conversationId !== this.conversationId || this.wikiWindow || this.navigating || this.paused()) throw Error("OMP action unavailable");
					await chat.setStream(msg.settings);
					return;
				case "omp_session_preview": {
					const { requestId, conversationId, name, kind } = msg;
					if (conversationId !== this.conversationId || this.wikiWindow || chat.identity.wiki || this.paused() || this.navigating ||
						typeof requestId !== "string" || !uuid.test(requestId) || name !== undefined && typeof name !== "string" ||
						kind !== "local" && kind !== "link") throw Error("Conversation unavailable");
					const reply = source ?? ((result: ServerMessage) => this.emit(result));
					const id = chat.identity.nativeId ?? chat.identity.id;
					const preview = kind === "link" ? { link: lastConversationTarget(chat.state.messages, "link") } :
						await previewLocalFile(chat.sessionDir, id, chat.identity.file, name).catch(() => ({ unavailable: true }));
					if (this.active === chat && !this.navigating && !this.disposed && id === (chat.identity.nativeId ?? chat.identity.id)) {
						reply({ type: "omp_session_preview_result", requestId, conversationId, ...preview });
					}
					return;
				}
				case "omp_last_assistant": {
					if (msg.conversationId !== this.conversationId || this.navigating || this.paused() ||
						typeof msg.requestId !== "string" || !msg.requestId || msg.requestId.length > 128) throw Error("Conversation unavailable");
					await chat.open();
					if (this.active !== chat) return;
					const id = chat.identity.nativeId ?? chat.identity.id;
					let data: unknown;
					if (msg.target !== undefined) {
						if (this.wikiWindow || chat.identity.wiki || !["local","cmd","code","link"].includes(msg.target)) throw Error("Copy target unavailable");
						data = { text: msg.target === "local" ? await localDirectory(chat.sessionDir, id, chat.identity.file).catch(() => undefined)
							: lastConversationTarget(chat.state.messages, msg.target) };
					} else data = chat.interactive ? { text: messageText(chat.state.messages.findLast(m => m.role === "assistant")) }
						: (await chat.command("get_last_assistant_text")).data;
					const reply = source ?? ((result: ServerMessage) => this.emit(result));
					if (this.active === chat && !this.navigating && !this.disposed && id === (chat.identity.nativeId ?? chat.identity.id)) reply({
						type: "omp_last_assistant_result", conversationId: chat.identity.id, requestId: msg.requestId,
						text: isRecord(data) && typeof data.text === "string" ? data.text : undefined,
					});
					return;
				}
				case "omp_model_picker":
					if (msg.conversationId !== this.conversationId || typeof msg.requestId !== "string" || !msg.requestId || msg.requestId.length > 128) throw Error("Conversation changed");
					try {
						if (this.paused() || this.navigating) throw Error("OMP model picker unavailable");
						await chat.open();
						await chat.modelPicker(msg);
					} catch (error) {
						if (this.active === chat) this.emit({ type: "omp_model_picker_result", requestId: msg.requestId, conversationId: msg.conversationId,
							recent: 0, total: 0, rows: [], error: (error as Error).message });
					}
					return;
				case "omp_audio":
					if (!source || !this.sinks.has(source)) throw Error("Audio connection unavailable");
					await chat.audio.handle(msg, source, !this.wikiWindow && !this.paused() && !this.navigating && chat.allowsAudio, !!chat.state.omp?.desktopAudio);
					return;
				case "omp_activity": case "omp_goal": case "omp_set_todos": case "omp_prediction":
					if (msg.conversationId !== this.conversationId || this.wikiWindow || this.paused()) throw Error("OMP action unavailable");
					if (msg.type === "omp_activity") await chat.activityAction(msg);
					else if (msg.type === "omp_goal") await chat.goalAction(msg);
					else if (msg.type === "omp_set_todos") await chat.setTodos(msg);
					else await chat.prediction(msg);
					return;
				case "omp_permission":
					if (msg.conversationId !== this.conversationId || this.paused()) throw Error("Conversation changed");
					chat.setPermission(msg.key, msg.enabled, msg.version); return;
				case "omp_model_catalog":
				case "omp_test_model": {
					const { requestId, conversationId } = msg;
					if (!source || !this.sinks.has(source) || typeof requestId !== "string" || !uuid.test(requestId) ||
						conversationId !== this.conversationId || this.disposed || this.navigating || this.paused()) throw Error("Model settings unavailable");
					const profile = chat.state.omp?.profile;
					if (msg.type === "omp_model_catalog") {
						try {
							if (!profile) throw Error("No active profile");
							source({ type: "omp_model_catalog_result", requestId, conversationId, providers: configuredProviders(profile) });
						} catch {
							source({ type: "omp_model_catalog_result", requestId, conversationId, providers: [], unavailable: true });
						}
						return;
					}
					const reply = { type: "omp_test_model_result", requestId, conversationId } as const;
					if (!profile || this.modelTest) {
						source({ ...reply, status: this.modelTest ? "busy" : "invalid", elapsedMs: 0 });
						return;
					}
					const started = performance.now(), controller = new AbortController();
					this.modelTest = { source, controller };
					try {
						const result = await testOmpModel(profile, msg, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
						if (!controller.signal.aborted && this.active === chat && this.sinks.has(source)) {
							source({ ...reply, ...result, elapsedMs: Math.round(performance.now() - started) });
						}
					} finally { this.modelTest = undefined; }
					return;
				}
				case "omp_configure_model": {
					if (msg.conversationId !== this.conversationId || this.paused() || this.busy) throw Error("Wait for this conversation to be idle");
					const profile = msg.profile ?? (this.wikiWindow ? "wiki" : "chat");
					if (!["all","chat","wiki","ssh","playground"].includes(profile) || this.wikiWindow && profile !== "wiki" && profile !== "all") throw Error("Invalid model profile");
					const assistants = {
						wiki: initialOmpProfile(this.store.dataDir, "wiki"), ssh: initialOmpProfile(this.store.dataDir, "ssh"),
						playground: initialOmpProfile(this.store.dataDir, "playground"),
					};
					const path = profile === "chat" || profile === "all" ? chat.state.omp?.profile : assistants[profile];
					if (!path) throw Error("OMP profile is unavailable");
					const destinations = profile !== "all" ? undefined : !this.wikiWindow ? assistants : {
						chat: this.wikiModel?.profile || await resolveChatProfile(this.store.dataDir, chat.identity.cwd),
						ssh: assistants.ssh, playground: assistants.playground,
					};
					if (this.active !== chat || this.disposed || this.busy || this.paused()) throw Error("Conversation changed");
					const count = configureOmpModel(path, msg, destinations);
					if (profile === "all") {
						this.modelsChanged(false);
						this.onSharedModelsSaved?.();
					}
					if (profile !== "all" && profile !== (this.wikiWindow ? "wiki" : "chat")) {
						const label = msg.modelId ?? msg.provider + " × " + count;
						this.emit({ type: "notice", level: "info", text: "OMP · " + profile + " · " + label });
						return;
					}
					// Registering a model must not switch an existing conversation.
					this.staleCatalogs.delete(chat);
					await chat.reload(true);
					this.catalogs(); this.flushSnapshot(true); return;
				}
				case "omp_recheck": await this.openWithCatalog(chat); if (chat.isOpen) await chat.refreshModels(); this.catalogs(); this.flushSnapshot(true); return;
				case "set_run_settings":
					if (msg.conversationId !== this.conversationId || this.paused()) throw Error("Conversation changed");
					if (typeof msg.autoCompaction === "boolean") await chat.command("set_auto_compaction", { enabled: msg.autoCompaction });
					if (typeof msg.autoRetry === "boolean") await chat.setAutoRetry(msg.autoRetry);
					if (typeof msg.fastMode === "boolean") await chat.command("set_fast_mode", { enabled: msg.fastMode });
					if (typeof msg.slowMode === "boolean") await chat.command("set_slow_mode", { enabled: msg.slowMode });
					if (msg.steeringMode === "all" || msg.steeringMode === "one-at-a-time") await chat.command("set_steering_mode", { mode: msg.steeringMode });
					if (msg.followUpMode === "all" || msg.followUpMode === "one-at-a-time") await chat.command("set_follow_up_mode", { mode: msg.followUpMode });
					if (msg.interruptMode === "immediate" || msg.interruptMode === "wait") await chat.command("set_interrupt_mode", { mode: msg.interruptMode });
					await chat.refresh(); return;
				case "remove_queued_message": {
					if (msg.conversationId !== this.conversationId) throw Error("Conversation changed");
					if (typeof msg.message !== "string" || (msg.queue !== "steering" && msg.queue !== "followUp")) throw Error("Invalid queued message");
					const { data } = await chat.command("remove_queued_message", { message: msg.message, queue: msg.queue });
					if (isRecord(data) && data.imagesDropped) this.emit({ type: "notice", conversationId: msg.conversationId, level: "warning", text: "OMP omitted queued images because they exceeded the transfer limit" });
					await chat.refresh(); return;
				}
				case "promote_queued_message":
					if (msg.conversationId !== this.conversationId) throw Error("Conversation changed");
					if (typeof msg.message !== "string") throw Error("Invalid queued message");
					await chat.command("promote_queued_message", { message: msg.message });
					await chat.refresh(); return;
				case "abort_and_deliver_queue":
					if (msg.conversationId !== this.conversationId) throw Error("Conversation changed");
					await chat.command("abort_and_deliver_queue");
					await chat.refresh(); return;
				case "recall_queue": {
					if (msg.conversationId !== this.conversationId) throw Error("Conversation changed");
					const key = chat.identity.id + ":" + msg.requestId;
					const prior = this.recalled.get(key); if (prior) { this.emit(prior); return; }
					const { data } = await chat.command("abort_and_restore_queue");
					if (!isRecord(data)) throw Error("Invalid OMP queue reply");
					const { text, images, attachments, omittedAudio } = restoreQueue(data, this.clientId, this.store.dataDir);
					const value = { type: "queue_recalled" as const, conversationId: msg.conversationId, requestId: msg.requestId,
						text, images, ...(attachments.length && { attachments }) };
					this.recalled.set(key, value); this.emit(value);
					if (omittedAudio) this.emit({ type: "notice", conversationId: msg.conversationId, level: "warning",
						text: `Could not restore ${omittedAudio} audio attachment(s). Check the file format, 20 MiB limit and upload storage.` });
					if (data.truncated || data.imagesDropped) this.emit({ type: "notice", conversationId: msg.conversationId, level: "warning", text: "OMP returned a partial queue because it exceeded the transfer limit" });
					return;
				}
				case "queue_recall_ack": this.recalled.delete(msg.conversationId + ":" + msg.requestId); return;
				case "tree_abort_summary": {
					const { reqId, conversationId } = msg;
					try {
						if (conversationId !== this.conversationId || this.navigating || this.paused()) throw Error("Conversation unavailable");
						await chat.command("abort_branch_summary");
						this.emit({ type: "tree_navigate_result", conversationId, reqId, status: "aborted" });
					} catch (error) { this.emit({ type: "tree_navigate_result", conversationId, reqId, status: "error", error: (error as Error).message }); }
					return;
				}
				case "tree_get": case "tree_content": case "tree_preview": case "tree_label": case "tree_navigate": case "session_fork": case "session_clone": case "session_reopen": {
					const { reqId, conversationId } = msg;
					try {
						if (conversationId !== this.conversationId || this.navigating || this.paused()) throw Error("Conversation unavailable");
						if (msg.type === "session_reopen") { await chat.reload(); if (this.active === chat) this.catalogs(); }
						else {
							const tree = await readTree(chat, msg.type === "tree_get" ? msg.filter : undefined, msg.type === "tree_get" ? msg.query : undefined);
							if (this.active !== chat) throw Error("Conversation changed");
							if (msg.type === "tree_get") {
								this.emit({ type: "tree", conversationId, reqId, nodes: tree.nodes, revision: tree.revision, leafId: tree.leafId, truncated: tree.truncated }); return;
							}
							const id = "targetId" in msg ? msg.targetId : "entryId" in msg ? msg.entryId : undefined;
							const entry = id ? tree.byId.get(id) : undefined;
							if (id && !entry) throw Error("Unknown OMP entry");
							if (msg.type === "tree_content") {
								const m = entry?.message;
								const text = tree.content(entry!);
								this.emit({ type: "tree_content_result", conversationId, reqId, entryId: msg.entryId, content: isRecord(m) && m.role === "user" ? text : text.slice(0, 256000), toolCallId: isRecord(m) && typeof m.toolCallId === "string" ? m.toolCallId : undefined }); return;
							}
							if (msg.type === "tree_preview") {
								const target = tree.path(msg.targetId), abandoned = [...tree.active].filter(k => !target.has(k));
								this.emit({ type: "tree_preview_result", conversationId, reqId, entryCount: abandoned.length, commonAncestorId: [...tree.active].find(k => target.has(k)) ?? null }); return;
							}
							if (msg.type === "tree_label") await chat.command("set_label", { entryId: id, label: msg.label ?? undefined });
							else if (msg.type === "tree_navigate") {
								if (msg.abortRunning) await chat.abort();
								const { data } = await chat.command("navigate_tree", { entryId: id, summarize: msg.summary !== "none", customInstructions: msg.customInstructions });
								if (!isRecord(data)) throw Error("Invalid OMP navigation result");
								await chat.history(); this.flushSnapshot(true);
								this.emit({ type: "tree_navigate_result", conversationId, reqId, status: data.aborted ? "aborted" : data.cancelled ? "cancelled" : "ok", editorText: typeof data.editorText === "string" ? data.editorText : undefined }); return;
							} else {
								const { editorText, target } = msg.type === "session_fork" ? await this.forkChat(chat, msg.entryId, msg.position) : await this.forkChat(chat);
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
					await chat.history();
					const original = chat.state.messages.find(m => m.id === msg.messageId && m.role === "user");
					if (!original?.entryId || msg.entryId && original.entryId !== msg.entryId || typeof msg.text !== "string" ||
						!msg.text.trim() && !msg.attachments?.some(a => a.audioRef)) throw Error("Original OMP entry unavailable");
					const { action, template, retain } = routeInput(chat, msg.text);
					if (action || retain && msg.attachments?.length) throw Error("Use the composer for this command");
					const attachments = await resolveOmpAttachments(chat, msg.attachments);
					const asides = await buildAttachmentMessages({ cwd: chat.identity.cwd, clientId: this.clientId, emit: m => this.emit(m) }, attachments);
					const prompt = composeOmpPrompt(msg.text, asides, template);
					if (!prompt.message.trim() && !prompt.images.length) throw Error("Empty edit");
					if (this.active !== chat || chat.busy || this.navigating) throw Error("Conversation changed");
					let target = chat;
					if (msg.newSession) ({ target } = await this.forkChat(chat, original.entryId, "before"));
					else {
						const result = await chat.command("navigate_tree", { entryId: original.entryId });
						if (!isRecord(result.data) || result.data.aborted || result.data.cancelled) throw Error("OMP cancelled the edit");
						await chat.history(); this.flushSnapshot(true);
					}
					if (this.active !== target || this.navigating || target.busy || this.paused()) throw Error("Conversation changed");
					await target.submit(prompt.message, prompt.images, false); return;
				}
				case "rename_session": case "delete_session": {
					const target = [...this.identities.values()].find(i => i.cwd === this.cwd && (i.id === msg.path || i.file === msg.path));
					if (!target || this.wikiWindow || this.paused() || this.navigating) throw Error("Unknown conversation");
					const closing = this.retiring.get(target.id);
					if (closing) await closing;
					const runtime = this.chats.get(target.id);
					if (runtime?.busy) throw Error("Conversation busy");
					if (msg.type === "rename_session") {
						const title = msg.name?.trim(); if (!title || title.length > 120) throw Error("Invalid conversation name");
						const selected = this.chat(target); await selected.open(); await selected.command("set_session_name", { name: title }); target.title = title;
					} else {
						if (target.id === this.conversationId) await this.select(this.create(this.cwd));
						await runtime?.close(); this.chats.delete(target.id);
						const registry = join(this.store.dataDir, "omp");
						const transcripts = [...(target.planOrigins ?? []), { id: target.nativeId ?? target.id, file: target.file }];
						const locks = [];
						try {
							for (const id of new Set([target.id, ...transcripts.map(t => t.id)])) locks.push(acquireSessionOwnership(registry, id));
							const paths = [];
							for (const { id, file } of transcripts) {
								if (!file || !existsSync(file)) continue;
								if (!file.endsWith("_" + id + ".jsonl") || dirname(realpathSync(file)) !== realpathSync(join(registry, "conversations", target.storageId ?? target.id))) throw Error("Invalid OMP transcript path");
								paths.push(file);
							}
							for (const file of paths) {
								rmSync(file, { force: true });
								rmSync(file.slice(0, -6), { recursive: true, force: true });
							}
							this.identities.delete(target.id);
						} finally { for (const lock of locks.reverse()) lock.release(); }
					}
					this.save(); this.catalogs(); this.flushSnapshot(true); return;
				}
				case "get_state": this.flushSnapshot(true); return;
				case "check_update": await checkUpdate(msg => this.emit(msg)); return;
				case "get_commands": this.emit({ type: "slash_commands", commands: chat.commands }); return;
				case "list_models": if (chat.isOpen) await chat.refreshModels(); this.catalogs(); return;
				case "login_provider": case "list_logout_accounts": case "logout_provider": {
					const { provider, conversationId } = msg;
					if (conversationId !== this.conversationId || this.wikiWindow || this.navigating) throw Error("OMP account unavailable");
					if (typeof provider !== "string" || !provider.trim() || provider !== provider.trim() || provider.length > 120) throw Error("Invalid OMP provider");
					if (msg.type !== "login_provider" && (typeof msg.requestId !== "string" || !msg.requestId || msg.requestId.length > 128)) throw Error("Invalid account request");
					const reply = (result: ServerMessage) => {
						if (this.active !== chat || this.navigating || this.disposed) return;
						if (!source) this.emit(result);
						else if (this.sinks.has(source)) source(result);
					};
					try {
						if (this.paused()) throw Error("OMP account unavailable");
						if (msg.type !== "list_logout_accounts") {
							await chat.changeAccount(msg);
							if (this.active === chat) this.catalogs();
						}
						// OMP refreshes its store on logout. Only query after the
						// acknowledgement, even for a provider with multiple accounts.
						if (msg.type !== "login_provider") reply({ type: "logout_accounts", requestId: msg.requestId,
							conversationId, provider, accounts: await chat.logoutAccounts(provider) });
					} catch (error) {
						if (msg.type === "login_provider") throw error;
						reply({ type: "logout_accounts", requestId: msg.requestId, conversationId, provider, accounts: [], error: (error as Error).message });
					}
					return;
				}

				case "set_model": {
					await chat.open();
					if (this.active !== chat || this.navigating) throw Error("Conversation changed");
					const key = typeof msg.modelId === "string" ? msg.modelId : "";
					const slash = key.indexOf("/");
					if (slash < 1 || slash === key.length - 1 || key.length > 2048 || /[\x00-\x1f]/.test(key)) throw Error("Invalid model reference");
					// The native picker can see a newly discovered model before the
					// cached catalog does. OMP validates it against this session's registry.
					const payload: Record<string, unknown> = { provider: key.slice(0, slash), modelId: key.slice(slash + 1) };
					if (typeof msg.role === "string" && msg.role.trim() && msg.role.length <= 120) payload.role = msg.role.trim();
					if (typeof msg.thinkingLevel === "string" && msg.thinkingLevel.trim() && msg.thinkingLevel.length <= 64) payload.thinkingLevel = msg.thinkingLevel.trim();
					await chat.setModel(payload); return;
				}
				case "cycle_model": case "cycle_thinking": {
					if (msg.conversationId !== this.conversationId || this.wikiWindow || chat.identity.wiki || this.paused() || this.navigating || chat.busy) throw Error("OMP action unavailable");
					const { data } = await chat.command(msg.type === "cycle_model" ? "cycle_model" : "cycle_thinking_level");
					await chat.refresh();
					if (data === null) this.emit({ type: "notice", conversationId: chat.identity.id, level: "info",
						text: msg.type === "cycle_model" ? "OMP has no other model in this scope" : "No other thinking level is available for this model" });
					return;
				}
				case "set_thinking": await chat.open(); await chat.setThinking(msg.level); return;
				case "get_cache_warming": await chat.refresh(); return;
				case "set_cache_warming": {
					if (this.paused()) throw Error("Service paused");
					if (msg.mode !== "off" && msg.mode !== "streaming" && msg.mode !== "idle") throw Error("Invalid cache warming mode");
					await chat.setCacheWarmingMode(msg.mode);
					await chat.refresh(); return;
				}
				case "dialog_response": if (msg.conversationId === chat.identity.id) chat.dialog(msg.id, msg.value); return;
				case "new_chat": {
					// Binding can assign a file before it has read history. Let a
					// potentially blank chat finish that check without holding the
					// navigation lock. A later project switch takes precedence.
					if (chat.initializing && !chat.identity.count && !chat.running) {
						await chat.initializing;
						if (this.disposed || this.active !== chat) return;
					}
					if (chat.reusableBlank) { this.flushSnapshot(true); return; }
					const blank = [...this.chats.values()].find(c => c.identity.cwd === this.cwd && c.reusableBlank);
					await this.select(blank?.identity ?? this.create(this.cwd)); return;
				}
				case "switch_conversation": case "switch_session": {
					const target = msg.type === "switch_conversation" ? this.identities.get(msg.id) : [...this.identities.values()].find(c => c.file === msg.path || c.id === msg.path);
					if (!target) throw Error("Unknown OMP conversation");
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
						const existing = [...this.identities.values()].filter(c => projectRootKey(c.cwd) === projectRootKey(cwd)).sort((a,b) => b.updated - a.updated)[0];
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
					const data = chat.isOpen && !chat.interactive ? (await chat.command("get_state")).data : undefined;
					this.emit({ type: "settings_state", settings: { ...prefs, disabledPlugins: prefs.disabledPlugins ?? [], effectiveSystemPrompt: isRecord(data) && Array.isArray(data.systemPrompt) ? data.systemPrompt.filter(v => typeof v === "string").join("\n\n") : "" } }); return;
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
				default: throw Error("Unsupported OMP workbench operation: " + msg.type);
			}
		} catch (error) { this.emit({ type: "notice", conversationId: chat.identity.id, level: "error", text: (error as Error).message }); }
	}
	messageAudio(conversationId: string, messageId: string, id: string) {
		return readMessageAudio(this.active.state, { conversationId, messageId, id });
	}
	toolOutput(conversationId: string, toolCallId: string, resultId?: string) {
		if (conversationId !== this.conversationId) throw Error("Unknown conversation");
		return nativeToolText(this.active, toolCallId, resultId);
	}
	get remotePrincipal() { return this.active.remotePrincipal; }
	get activeIsWiki() { return !!this.active.identity.wiki; }
	get activeDocument() { return this.active.identity.documentPath; }
	get running() { return this.active.running; }
	async wikiRequest(request: Record<string, unknown>) {
		const { action, path, id, title } = request;
		const current = this.active.identity, cwd = current.cwd;
		const rows = this.wikiCatalog.list(cwd);
		if (action === "chat-list") return rows.filter(c => c.count && (!path || path === c.documentPath)).map(c => ({ id: c.id, title: c.title ?? "Wiki", updated: c.updated, documentPath: c.documentPath, references: c.references ?? [] }));
		if (request.conversationId !== this.conversationId || !this.activeIsWiki || this.paused() || this.navigating) throw Error("Wiki conversation unavailable");
		const context = () => ({ conversationId: this.conversationId, sessionId: this.conversationId, documentPath: this.active.identity.documentPath, references: this.active.identity.references ?? [], isStreaming: this.active.running });
		if (action === "chat-context") { this.flushSnapshot(true); return context(); }
		// The document may open while its OMP process initializes. Admissions
		// and native runs still exclude competing Wiki mutations.
		if (this.wikiOperation || this.active.running) throw Error("Wait for the current Wiki operation");
		this.wikiOperation = true;
		try {
			const document = path ? wikiResourcePath(cwd, path) : undefined;
			if (action === "chat-references" || action === "chat-validate-references") {
				if (!Array.isArray(request.references) || request.references.length > 100) throw Error("Invalid Wiki references");
				const references = [...new Set(request.references.map(p => wikiResourcePath(cwd, p)))];
				if (action === "chat-references") { current.references = references; this.wikiCatalog.save(current); this.save(); }
				return { sessionId: current.id, references };
			}
			const target = action === "chat-document"
				? (rows.find(c => !!document && c.documentPath === document && c.count > 0) ?? rows.find(c => !!document && c.documentPath === document && c.owner === this.clientId))
				: action === "chat-resume" ? rows.find(c => c.count) : rows.find(c => c.id === id);
			if (["chat-open","chat-delete","chat-rename"].includes(String(action)) && (!target || document && document !== target.documentPath)) throw Error("Wiki conversation unavailable");
			if (action === "chat-rename") {
				if (typeof title !== "string" || !title.trim() || title.length > 120) throw Error("Invalid Wiki title");
				const selected = this.identities.get(target!.id) ?? target!;
				selected.title = title.trim(); this.wikiCatalog.save(selected); this.save(); return { ok: true };
			}
			if (action === "chat-delete") {
				if (!target || this.chats.get(target.id)?.busy) throw Error("Wiki conversation busy");
				await this.releaseOwner?.(target.id);
				const deletingActive = current.id === target.id;
				if (deletingActive) await this.select(this.create(cwd));
				await this.retiring.get(target.id);
				await this.chats.get(target.id)?.close(); this.chats.delete(target.id);
				const lock = acquireSessionOwnership(join(this.store.dataDir, "omp"), target.id);
				try {
					rmSync(join(this.store.dataDir, "omp", "conversations", target.id), { recursive: true, force: true });
					this.wikiCatalog.remove(cwd, target.id); this.identities.delete(target.id); this.save();
				} finally { lock.release(); }
				if (deletingActive && document) { this.active.identity.documentPath = document; this.active.identity.updated = Date.now(); this.wikiCatalog.save(this.active.identity); this.save(); }
				return context();
			} else if (["chat-document","chat-resume","chat-open","chat-new","new-conversation"].includes(String(action))) {
				if (target && target.id !== current.id) {
					await this.releaseOwner?.(target.id);
					const identity = { ...target, owner: this.clientId };
					this.identities.set(identity.id, identity); await this.select(identity, action === "chat-document" && !target.count);
				} else if (action === "new-conversation" || action === "chat-new" || action === "chat-document" && !target && (current.count || current.documentPath)) await this.select(this.create(cwd), true);
			} else throw Error("Unknown Wiki action");
			if (document) this.active.identity.documentPath = document;
			this.active.identity.updated = Date.now(); this.wikiCatalog.save(this.active.identity); this.save(); return context();
		} finally { this.wikiOperation = false; }
	}

	async close() {
		this.disposed = true;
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
			this.wikiCatalog.close();
			const failed = results.find(result => result.status === "rejected");
			if (failed) throw failed.reason;
		}
	}
}
