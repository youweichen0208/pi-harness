import { hasPendingDelegate } from "./delegate-notification.js";
import { handoffContextExtension, handoffReadToolDefinition, needsHandoffRead, stageHandoff, summarizeHandoff, validateHandoffWindow } from "./handoff.js";
import { handoffStore } from "./handoff-store.js";
import { remoteAssociation } from "./remote-context.js";
import { attachAutomaticThinking, thinkingStatus } from "./automatic-thinking.js";
import { engineeringTodoExtension, todoProjection } from "./engineering-todo.js";
import { sessionRequestHistory } from "./session-request-history.js";
import { withSummaryTrace } from "./summary-trace.js";
import { editDiagnostics } from "./edit-diagnostics.js";
import { toolLoopGuard } from "./tool-loop-guard.js";
import { identifySkillRead } from "./skill-read.js";
import { backgroundBash, commandViews, hasRunningCommand, stopRequestCommands } from "./background-bash.js";
import { getDocumentSettings } from "./document-extension-settings.js";
import { engineeringResources } from "./engineering-skills.js";
import { knowledgeExtension, validKnowledgeTool } from "./knowledge-tools.js";
import { emptyKnowledgeState, parseKnowledgeCommand, toolsForKnowledgeMode, type DeferredKnowledgePrompt, type KnowledgeRequestContext } from "./knowledge-requests.js";
import { assertKnowledgeEvidenceAccess, canonicalSourceRoot, KnowledgeScopeError, resolveRequestScope, resolveWorkspaceScope } from "./knowledge-sources.js";
import { branchEvidence, KNOWLEDGE_EVIDENCE_ENTRY } from "./knowledge-evidence.js";
import { KnowledgeLibrary } from "./knowledge-library.js";
import { ProjectWorkspaceStore } from "./project-workspaces.js";
import { WikiService } from "./wiki-service.js";
import { bindCacheWarming, cacheWarmingView, setGlobalCacheWarming } from "./cache-warming.js";
import { CodemodeHistory } from "./codemode-history.js";
import { withOutputTokenFloor, withReasoningEnabled } from "./model-output-floor.js";
import { modelConfigurationChanged, modelSourcesFor, type ModelSourceSync } from "./model-source-sync.js";
import { WikiConversations } from "./wiki-conversations.js";
import { promptReceiptsFor } from "./prompt-receipts.js";
import type { PromptResult } from "./protocol.js";
import { withSessionErrors } from "./session-errors.js";
import { WikiChatStore } from "./wiki-chat-store.js";
import { isSelectableProvider } from "./provider-catalog.js";
import { modelMatchesEndpoint } from "./model-endpoint-availability.js";
import { reloadSession, sessionReloadRevision, waitForSessionReload } from "./session-reload.js";
import { bumpExtensionModuleCache, registerExtensionModuleScope } from "./extension-module-cache.js";
import { frozenAttachmentText, resolveNativeAttachments, restoreFrozenAttachment } from "./user-attachments.js";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { SessionTreeController } from "./session-tree-controller.js";
import { SessionBranchCounts } from "./session-file-read.js";
import { SessionExportService, type SessionExportFormat } from "./session-export.js";
import { isSessionDirectory } from "./session-directory.js";
import type { TreeRequest } from "./protocol.js";
import { createHash, randomUUID } from "node:crypto";
import { recoveryEvent, isRecovering, recoverySnapshot } from "./recovery-state.js";
import { RunRecoveryCoordinator } from "./run-recovery.js";
import { Readable } from "node:stream";
import { openToolOutput, toolOutputManifest, toolOutputId } from "./tool-output.js";
import { nativeToolDetails, streamsThoughtSummaries, toolExitCode } from "./serialize.js";
import { flushPromptReload, getSystemPromptState, promptReloadStatus, promptUsesFile, queuePromptReload, writeSystemPromptFile } from "./system-prompt-files.js";
import { embeddedBrowser } from "./embedded-browser.js";
import { desktopControl, desktopSupported } from "./desktop-control.js";
import { parseNativeMcpStatus } from "./native-mcp-presentation.js";
import { codemodeDetails } from "./codemode-presentation.js";
import { NativeMcpConfigService } from "./native-mcp-config.js";

import type { ClientMessage } from "./protocol.js";
import { conversationSettings, setConversationRunSettings, nativeToolExtensions } from "./native-tools.js";
import { ProviderAuthService } from "./provider-auth.js";
import { packageManagerFor, updateTargets, checkComponents, componentRestartRequired, updateComponentPackage } from "./component-updates.js";
import { toolOutputUpdate } from "./tool-output.js";
import { ThinkingTimings, ThinkingDurationStore } from "./thinking-timing.js";
import { deliverPrompt, recallPending } from "./prompt-delivery.js";
import type { PromptAttachment } from "./protocol.js";
import { validateEditorSnapshots } from "./editor-snapshot.js";

import { QueryCache } from "./query-cache.js";
import {
	DEFAULT_CONV_TITLE,
	MAX_OPEN_CONVERSATIONS,
	QuiesceRejectedError,
	conversationTitle,
	skillAwareTitleText,
	type Conversation,
} from "./conversation.js";
import { browseDirs } from "./dir-browser.js";
import { projectToolTextMessages } from "./tool-text-incidents.js";
import { unexecutedToolText, TOOL_TEXT_CONTINUE_PROMPT } from "./tool-text.js";

/** Upper bound of automatic requests per user prompt (each also needs real tool progress). */
export const TOOL_TEXT_MAX_CONTINUES = 1;
const readDesktopDefault = () => getDocumentSettings().desktopDefaultEnabled;
export { TOOL_TEXT_CONTINUE_PROMPT } from "./tool-text.js";
import { clientIdleMsFromEnv, isClientEvictable } from "./client-eviction.js";
import { PiConfigProbe, checkUpdate, installPiAgent, isPiCliInstalled } from "./pi-environment.js";
export { QuiesceRejectedError };
/**
 * AgentService — wraps the pi SDK (@earendil-works/pi-coding-agent) for the web
 * frontend. Each browser client (identified by a persistent clientId) gets its
 * own AgentSessionRuntime, but sessions live in the SDK default per-project
 * directory (<agentDir>/sessions/--<cwd>--/) — the same transcript files the
 * pi CLI/TUI use — so every conversation of a folder shows up everywhere.
 *
 * Streaming model: the SDK emits AgentSessionEvents; we forward lightweight
 * `tool_delta` messages for live tool output and schedule throttled full-state
 * snapshots. The frontend is snapshot-driven (server is the source of truth),
 * so reconnects just re-request a snapshot.
 */
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,

	getAgentDir,
	ModelRuntime,
	SessionManager,
	VERSION,
	type AgentSession,
	type AgentSessionEvent,
	type AgentSessionRuntime,
	type CreateAgentSessionRuntimeFactory,

} from "@earendil-works/pi-coding-agent";
// pi-coding-agent 自己压缩历史消息（agent-session.js 的 compact()）走的也是这两个
// 调用，不是我们临时拼出来的私活。声明成显式依赖、锁成跟 pi-coding-agent 完全
// 一致的版本号，保证两边用的是同一份实现。
import { estimateContextParts } from "./context-breakdown.js";
import type {   PluginToolEvent } from "./plugins.js";
import { SettingsService } from "./settings-service.js";

import { SlashCommandsService, parseSlash } from "./slash-commands.js";
import { ModelAdminService } from "./model-admin.js";
import { FilesService, existingConversationFiles, workspacePath, type FileReadOptions } from "./files-service.js";
import { CodeSearch } from "./code-search.js";
import {

	ClientStateStore,
	type DiskProjectSummary,
	mergeProjectSummaries,
} from "./client-state.js";
import { WebUIContext } from "./webui-context.js";
import {
	buildAttachmentMessages,

} from "./attachments.js";
import type {
		CommandDef,
		ConversationSummary,

		ServerMessage,
		SessionSummary,
		UiMessage,

		UiState,
		UiTraceSnapshot,
} from "./protocol.js";
import {
	serializeMessage,
	contentFingerprint,
	serializeCommandPreview,
	serializeChangePreview,
	changePreviewDue,
	serializeStreamingMessage,
	type AgentMessage,
} from "./serialize.js";
import { deriveTaskProgress } from "./task-progress.js";
import { SnapshotTimings, type TimingsReport } from "./snapshot-timings.js";
import { createExecutionTraceExtension, ExecutionTraceRegistry } from "./execution-trace.js";
import { stripAnsi } from "./ansi.js";


import {
	loadCommands,
	saveCommandsFile,
	TerminalManager,
} from "./terminals.js";
import { projectRootKey, TerminalRegistry, type ProjectRootKey } from "./terminal-registry.js";

const SNAPSHOT_INTERVAL_MS = 60;
/** While assistant deltas are flowing, live rendering is carried by
 *  message_delta — full snapshots become pure reconciliation checkpoints, so
 *  send them on a slow event-driven cadence (see flushSnapshot call-sites:
 *  agent_settled flushes immediately; tool boundaries share a short checkpoint). */
const STREAMING_SNAPSHOT_INTERVAL_MS = 2000;
/** Deltas newer than this keep the streaming (low-frequency) snapshot cadence. */
const DELTA_ACTIVE_WINDOW_MS = 1500;
const WIDGET_REFRESH_MS = 2000;
/** Model-stall watchdog: warn (don't abort — deep thinking can be legitimately
 *  quiet for minutes) when a streaming run produced NO SDK events for this long.
 *  Covers the failure class the per-tool watchdog cannot see: half-open API
 *  connections / hung proxies where no tool is running and no error is thrown.
 *  Override: PI_WEB_STALL_NOTIFY_MS (milliseconds; 0 disables). */
const STALL_NOTIFY_MS = (() => {
	const v = Number(process.env.PI_WEB_STALL_NOTIFY_MS);
	return Number.isFinite(v) && v >= 0 ? v : 180_000;
})();
/** Serialization-cache headroom per conversation (see serializeCached): the
 *  cache holds the current transcript plus this many stale entries (old
 *  tool-result revisions, abandoned branches) before evicting the oldest. */
const UI_MESSAGE_CACHE_CAP = 4096;
/** Preview panel cap: only the first 512KB of a file is ever read/sent. */

// ---------------------------------------------------------------------------
// Preview kind classification. The preview panel only opens image / video /
// text-editable files; everything else (exe, jar, archives, …) is refused so
// it is never read or sent to the browser. Media files are served over the
// /api/file HTTP endpoint instead of the WebSocket, so they are classified
// here but never read into the snapshot path.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Web UI context adapter — bridges extension UI calls (setWidget/notify) to the
// browser. Extensions like rpiv-todo render a TUI widget via
// `ui.setWidget(key, (tui, theme) => comp)`; we capture the component, render it
// with a mock theme to plain text lines, and push them to the client.
// ---------------------------------------------------------------------------

export { workspacePath };
// ---------------------------------------------------------------------------
// Per-client persisted UI state (<dataDir>/client-state.json)
// ---------------------------------------------------------------------------

/**
 * 用当前会话的模型给对话起一个短标题。
 *
 * 注意：这里踩了两块 SDK 的非公开地面，都是有意为之、也都做了兜底——
 *   1. `_getSummarizationRequestAuth` 是 AgentSession 的私有方法（下划线开头，
 *      .d.ts 里只 declare、不给类型）。SDK 自己的 compact() 就是靠它解析
 *      summarization 请求要用的 { model, apiKey, headers, env }，我们复用同一条
 *      路径，省得自己再拼一遍 auth / baseUrl 解析。
 *   2. `@earendil-works/pi-ai/compat` 这个入口，它自己的 .d.ts 里就写着是临时
 *      兼容层，将来会随 ModelManager 迁移一起删掉。
 *
 * 所以整个函数包在 try/catch 里，方法不存在时用 typeof 判掉直接返回 null。任何
 * 一步失败都只是「拿不到 AI 标题」，调用方会保留截断的兜底标题，用户侧看不到任何
 * 报错。将来 SDK 把这两个口子改了，表现就是标题退回截断版本，不会崩。
 */

export class ClientSession {
	private readonly snapshotStats = new WeakMap<AgentSession, { messages: AgentMessage[]; length: number; model: unknown; prompt: string; revision: unknown; stats: UiState["stats"] }>();
	readonly clientId: string;
	/** Bounded snapshot sampler; per-message byte scans require detail mode. */
	readonly timings = new SnapshotTimings();
	readonly executionTraces: ExecutionTraceRegistry;
	private readonly sessionExports: SessionExportService;
	private promptTraceSeq = 0;
	private static liveClients = new Map<string, ClientSession>();

	/** Set by AgentService.attach: reflects the SERVICE-wide quiesce flag
	 *  (server draining — new work rejected). Default false for direct use. */
	isQuiesced: () => boolean = () => false;
	cwd: string;
	/** pi config dir (auth/models/skills). */
	private readonly agentDir: string;
	/** Persisted per-client UI state (last workspace + recent projects). */
	private readonly stateStore: ClientStateStore;
	get wikiChats(): WikiChatStore { return new WikiChatStore(join(this.stateStore.dataDir, "wiki")); }
	readonly knowledgeWiki: WikiService;
	get connected(): boolean { return this.sinks.size > 0; }
	private wikiBlankDocuments = new Map<string, SessionManager>();
	wikiDocumentSession(path: string): SessionManager | undefined {
		return [...this.convs.values()].reverse().find(conv => conv.wiki && conv.cwd === this.cwd && this.wikiChats.settings(this.cwd, conv.session.sessionManager.getSessionId()).documentPath === path)?.session.sessionManager ?? this.wikiBlankDocuments.get(`${this.cwd}\0${path}`);
	}
	wikiSessionBusy(id: string): boolean { return [...this.convs.values()].some(conv => conv.wiki && conv.session.sessionManager.getSessionId() === id && (conv.session.isStreaming || conv.runRecovery?.pending)); }
	ownsWikiSession(id: string): boolean { return [...this.convs.values()].some(conv => conv.wiki && conv.session.sessionManager.getSessionId() === id); }
	private readonly thinkingDurationStore: ThinkingDurationStore;
	/** Open conversations — each owns its OWN runtime, so starting a new chat
	 *  or switching chats never interrupts an in-flight run. `runtime` and
	 *  `session` accessors below target the ACTIVE conversation. */
	private convs = new Map<string, Conversation>();
	/** Terminals belong to project workspaces, not conversations (see
	 *  terminal-registry.ts). Deleting a chat therefore never kills a PTY. */
	private readonly terminalRegistry = new TerminalRegistry((key) => (msg) => this.emitTerminal(key, msg));
	private activeId = "";
	private convSeq = 0;
	private creatingConversation = false;
	/** One ModelRuntime shared by all conversations — the model chosen in the
	 *  top bar applies to every chat, not just the one that set it. Seeded by
	 *  the first conversation and reused by later ones. */
	private sourceUnbind?: () => void;
	private sources?: ModelSourceSync;
	private sharedModelRuntime:
		| Awaited<ReturnType<typeof createAgentSessionServices>>["modelRuntime"]
		| undefined;

	// -----------------------------------------------------------------------
	// -----------------------------------------------------------------------

	private settingsSvc!: SettingsService; // 构造函数里创建（需要 clientId/stateStore）
	/** How long a hard abort waits for session.abort() to make the run idle
	 *  before force-resetting the conversation (model streams that ignore the
	 *  abort signal would otherwise leave the chat stuck forever). */
	private static readonly HARD_ABORT_TIMEOUT_MS = 15_000;
	/** Extra settle window after session.abort() returns: the run is only
	 *  considered stopped once its agent_settled event arrives. If it doesn't
	 *  (model stream stuck before the run even started), force-reset. */
	private static readonly HARD_ABORT_SETTLE_MS = 8_000;
	/** Live AbortControllers of THIS client's running bash tool calls — aborting
	 *  them kills only the command (agent run and conversation continue). */

	/** 文件树 / 预览读写 / SCM 查询 / watcher —— 自包含模块，见 files-service.ts。 */
	private readonly files = new FilesService({
		emit: (msg) => this.emit(msg),
		isDisposed: () => this.disposed,
		getCwd: () => this.cwd,
		getActiveCwd: () => this.conv?.cwd ?? this.cwd,
		resolveEvidence: (conversationId, cwd, id) => {
			const conv = this.convs.get(conversationId);
			if (!conv || conv.wiki || this.disposed || this.switchingWorkspace || this.activeId !== conversationId || conv.cwd !== cwd) return;
			const evidence = branchEvidence(conv.session.sessionManager, conversationId, id);
			if (!evidence) return;
			const source = assertKnowledgeEvidenceAccess(evidence, conversationId, cwd, this.knowledgeSourceState());
			const root = canonicalSourceRoot(source.root);
			if (evidence.canonicalRoot !== root) return;
			return { evidence, root };
		},
	});
	/** One ripgrep search at a time per client; a newer request replaces it. */
	private readonly codeSearch = new CodeSearch((msg) => { if (!this.disposed) this.emit(msg); });
	/** index.ts 注入（经 AgentService 拷贝到每个新会话）：把 SDK 工具执行事件转发给
	 *  插件（PluginManager.emitToolEvent）。未设置时不做任何事。 */
	onToolEvent: ((ev: PluginToolEvent) => void) | undefined = undefined;
	/** index.ts 注入：读取插件当前注册的 AI 工具（attach 时拷贝到每个新会话）。 */

	/** index.ts 注入：读取插件当前注册的斜杠命令（目录展示 + prompt 拦截执行）。 */

	/** 上一轮注入会话的插件工具名集合（用于检测注销/移除）。 */

	/** The active conversation (all session operations target it). */
	private get conv(): Conversation {
		const conv = this.convs.get(this.activeId);
		if (!conv) throw new Error("no active conversation");
		return conv;
	}
	/** Runtime of the active conversation. */
	/** Is the active conversation a Wiki conversation? The
	 * new-conversation route uses this to reject only document switches away
	 * from a still-streaming Wiki chat — entering Wiki mode from a running
	 * normal conversation stays allowed (it keeps running in the background). */
	get activeIsWiki(): boolean {
		return this.conv.wiki ?? false;
	}

	get runtime(): AgentSessionRuntime {
		return this.conv.runtime;
	}
	/** Session of the active conversation. */
	get conversationId(): string { return this.activeId; }
	get session(): AgentSession {
		return this.conv.session;
	}

	/** Canonical workspace key for a directory (public for snapshot construction).
	 *  Directories that no longer exist still get a stable key (resolved path) so
	 *  a stale conversation cannot crash a push; spawning into it is refused
	 *  later by safeCwd(). */
	terminalRegistryKeyOf(dir: string): ProjectRootKey {
		return projectRootKey(dir) ?? resolve(dir);
	}

	/** Memoized active workspace key. `emitTerminal` runs once per output batch
	 *  (every ~16ms per terminal) and must not stat/realpath the disk each time,
	 *  so the key is recomputed only when the active conversation or its cwd
	 *  actually changes. */
	private activeKeyCache: { id: string; cwd: string; key: ProjectRootKey } | null = null;

	/** Workspace key of the ACTIVE conversation. Falls back to the service cwd so
	 *  a terminal event during teardown (the registry is drained while the client
	 *  is disposing) can never throw "no active conversation". */
	private activeWorkspaceKey(): ProjectRootKey {
		const cwd = this.convs.get(this.activeId)?.cwd ?? this.cwd;
		const cached = this.activeKeyCache;
		if (cached && cached.id === this.activeId && cached.cwd === cwd) return cached.key;
		const key = this.terminalRegistryKeyOf(cwd);
		this.activeKeyCache = { id: this.activeId, cwd, key };
		return key;
	}

	/** Terminal manager for a workspace key, created on first use. */
	terminalsFor(key: ProjectRootKey): TerminalManager {
		return this.terminalRegistry.ensure(key);
	}

	/**
	 * Validate the workspace an inbound terminal message targets.
	 *
	 * The client's `workspaceId` is a HINT, never authority: it must canonicalize
	 * to a workspace this server already knows (the active one, an open
	 * conversation's project, a recent project, or a workspace that already owns
	 * terminals). Anything else is refused, so a typo or a forged id can never
	 * open a shell somewhere the user never opened.
	 */
	terminalWorkspace(workspaceId?: string): ProjectRootKey | undefined {
		const requested = workspaceId?.trim();
		if (!requested) return this.activeWorkspaceKey();
		// Fast paths first: keystrokes carry the canonical key we handed out, so
		// the common cases must stay string comparisons (no syscalls per input).
		if (this.terminalRegistry.has(requested)) return requested;
		if (requested === this.activeWorkspaceKey()) return requested;
		const key = projectRootKey(requested);
		if (!key) return undefined;
		if (this.terminalRegistry.has(key)) return key;
		if (key === this.activeWorkspaceKey()) return key;
		for (const conv of this.convs.values()) if (this.terminalRegistryKeyOf(conv.cwd) === key) return key;
		for (const project of this.stateStore.get(this.clientId).projects) if (this.terminalRegistryKeyOf(project.path) === key) return key;
		return undefined;
	}

	/** Manager for a validated key. `spawn` creates the workspace slot when
	 *  missing; read paths must not, or a stale id could resurrect empty state. */
	terminalManagerFor(key: ProjectRootKey | undefined, spawn = false): TerminalManager | undefined {
		if (!key) return undefined;
		return spawn ? this.terminalRegistry.ensure(key) : this.terminalRegistry.get(key);
	}

	/** Reclaim idle workspace slots (called after a tab close). Slots that still
	 *  own a live PTY are never touched. */
	reapIdleTerminalWorkspaces(): void {
		this.terminalRegistry.reap();
	}

	private emitTerminal(workspaceId: ProjectRootKey, msg: ServerMessage): void {
		// Only the ACTIVE workspace streams terminal traffic to the browser. The
		// others keep collecting output in their own PTY buffer; switching replays
		// it. terminal_list is filtered the same way, so a background workspace's
		// spawn/exit can never overwrite the tabs being displayed. Notices (e.g. a
		// size-limit rejection) still flow: they are client-wide UI events.
		if (msg.type === "terminal_output" || msg.type === "terminal_exit" || msg.type === "terminal_list") {
			if (workspaceId !== this.activeWorkspaceKey()) return;
			this.emit({ ...msg, workspaceId } as ServerMessage);
			return;
		}
		this.emit(msg);
	}

	/** Push the ACTIVE workspace's terminal list + retained output. Always pushes,
	 *  even when the workspace owns no terminals, so switching to a terminal-free
	 *  project clears the previous project's tabs. */
	private pushTerminals(): void {
		const workspaceId = this.activeWorkspaceKey();
		const manager = this.terminalRegistry.get(workspaceId);
		this.emit({ type: "terminal_list", workspaceId, terminals: manager?.list() ?? [] });
		for (const output of manager?.replay() ?? []) {
			this.emit({ type: "terminal_output", workspaceId, terminalId: output.terminalId, data: output.data });
		}
	}

	async systemPromptState() {
		const session=this.session,cwd=this.cwd;await flushPromptReload(session);
		return getSystemPromptState(session,cwd,this.agentDir);
	}
	async savePromptFile(id:string,version:string,content:string|undefined,restore:boolean) {
		const path=writeSystemPromptFile(this.session,this.cwd,this.agentDir,id,version,content,restore);
		for(const client of ClientSession.liveClients.values())for(const conv of client.convs.values()){
			if(!promptUsesFile(conv.session,conv.cwd,client.agentDir,path))continue;
			await queuePromptReload(conv.session,()=>{if(!client.disposed&&client.activeId===conv.id){client.pushSettings();void client.pushSlashCommands();client.flushSnapshot();}});
		}
	}
	async retryPromptReload(){await flushPromptReload(this.session,true);}

	/** The FULL system prompt actually in effect right now (AgentSession getter,
	 *  includes native sections such as
	 *  project context, skills and tool guidance). Read-only view source for
	 *  the settings panel. */
	private effectiveSystemPrompt(): string {
		try {
			const sp = this.session.systemPrompt;
			return typeof sp === "string" ? sp : "";
		} catch {
			// Session not ready yet.
			return "";
		}
	}

	private pendingMcpReload = new Set<string>();
	private mcpStatus = new WeakMap<AgentSession, { text: string; pending: boolean }>();
	private async reloadMcpConversation(conv: Conversation): Promise<void> {
		const trust = new NativeMcpConfigService().isTrusted(conv.cwd);
		conv.session.settingsManager.setProjectTrusted(trust);
		await reloadSession(conv.session);
		if (conv.id === this.activeId) await this.pushSlashCommands();
	}
	async nativeMcpRequest(msg: Extract<ClientMessage, { type: "native_mcp_request" }>): Promise<void> {
		const config = new NativeMcpConfigService();
		const requestSession = this.session;
		try {
			if (msg.cwd !== this.cwd || this.switchingWorkspace) throw new Error("Workspace unavailable");
			if (this.isQuiesced() && msg.action !== "get") throw new Error("Service draining");
			if (msg.action === "codemode") config.saveCodemode(this.cwd, msg.scope, msg.version ?? "", msg.codemode);
			if (msg.action === "save") config.save(this.cwd, msg.scope, msg.version ?? "", msg.document ?? {});
			if (msg.action === "trust") config.trust(this.cwd);
			if (msg.action === "radius") {
				if (!this.nativeModelRuntime.hasConfiguredAuth("radius")) throw new Error("Sign in to Radius first");
				const state = config.get(this.cwd, "global");
				const servers = (state.document.mcpServers ?? {}) as Record<string,Record<string,unknown>>;
				const existing = Object.entries(servers).find(([,entry]) => typeof entry.url === "string" && entry.url.replace(/\/+$/, "") === "https://radius.pi.dev/mcp");
				let name = existing?.[0] ?? "radius", index = 1; if (!existing) while (Object.hasOwn(servers,name)) name = `radius-${index++}`;
				const entry = { ...(existing?.[1] ?? {}), url: "https://radius.pi.dev/mcp", auth: { provider: "radius" } } as Record<string,unknown>; delete entry.oauth;
				config.save(this.cwd,"global",state.version,{ ...state.document, mcpServers: { ...servers, [name]: entry } });
				this.emit({ type: "notice", level: "info", text: `Radius MCP 已配置：${name}` });
			}
			if (msg.action === "command") {
				const runner = this.session.extensionRunner;
				const command = runner?.getCommand("mcp");
				if (!command || !/^(builtin:mcp|<inline:mcp>)$/.test(command.sourceInfo.path)) throw new Error("Official MCP command unavailable or replaced");
				if (this.session.isStreaming) throw new Error("Wait for the current task before managing connections");
				if (msg.name && !/^[\w.-]+$/.test(msg.name)) throw new Error("Invalid server name");
				await command.handler(msg.command === "status" ? "" : `${msg.command ?? ""} ${msg.name ?? ""}`, runner!.createCommandContext());
			}
			if (["save","trust","radius","codemode"].includes(msg.action)) {
				for (const cs of ClientSession.liveClients.values()) {
					for (const conv of cs.convs.values()) {
						if (msg.scope === "project" && msg.action !== "radius" && conv.cwd !== msg.cwd) continue;
						if (conv.session.isStreaming) cs.pendingMcpReload.add(conv.id);
						else await cs.reloadMcpConversation(conv);
					}
				}
			}
			if (this.cwd !== msg.cwd || this.session !== requestSession || this.switchingWorkspace) throw new Error("Workspace or conversation changed");
			const session = requestSession;
			const runner = session.extensionRunner;
			const command = runner?.getCommand("mcp");
			let cached = this.mcpStatus.get(session);
			if (!cached) { cached = { text: "", pending: false }; this.mcpStatus.set(session, cached); }
			if (command && /^(builtin:mcp|<inline:mcp>)$/.test(command.sourceInfo.path) && !cached.pending) {
				// Official /mcp waits for startup connections. Never block the settings reply on it.
				const context = runner!.createCommandContext(), target = cached;
				target.pending = true;
				void Promise.resolve(command.handler("", { ...context, mode: "rpc", ui: { ...context.ui, notify: (text: string) => { target.text = text; } } }))
					.catch(error => { target.text = String(error); }).finally(() => { target.pending = false; });
			}
			const statusText = cached.text;
			const tools = session.getAllTools().filter(tool => tool.name.startsWith("mcp__"));
			this.emit({ type: "native_mcp_result", requestId: msg.requestId, cwd: msg.cwd, state: config.get(msg.cwd,msg.scope),
				pending: [...ClientSession.liveClients.values()].some(cs => cs.pendingMcpReload.size > 0), tools: tools.map(tool => tool.name),
				toolInfo: tools.map(tool => ({ name: tool.name, exposure: tool.exposure, description: tool.description.slice(0, 2000), readOnly: tool.annotations?.readOnlyHint, destructive: tool.annotations?.destructiveHint })),
				servers: parseNativeMcpStatus(statusText), statusText,
				codemode: config.codemode(msg.cwd, msg.scope, session.settingsManager.getSettings().codemode),
				...(msg.action === "log" ? { log: config.log() } : {}),
			});
		} catch (error) { this.emit({ type: "native_mcp_result", requestId: msg.requestId, cwd: msg.cwd, error: (error as Error).message }); }
	}
	get nativeModelRuntime(): ModelRuntime { return this.runtime.services.modelRuntime; }
	readonly providerAuth = new ProviderAuthService(() => this.runtime.services.modelRuntime, message => this.emit(message), async () => { this.piConfig.invalidate(); await this.modelAdmin.listProviders(); await this.listModels(); this.flushSnapshot(); }, () => this.session.settingsManager.getOrCreateDeviceId());
	private get webUi(): WebUIContext { return this.conv.webUi; }
	private widgetsTimer: ReturnType<typeof setInterval> | null = null;
	/** Model-stall watchdog interval (see startStallTimer). */
	private stallTimer: ReturnType<typeof setInterval> | null = null;

	/** Connected sockets for this client (multiple tabs share the session). */
	private sinks = new Set<(msg: ServerMessage) => void>();
	private pendingNotices: ServerMessage[] = [];
	private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
	/** Timestamp of the most recent message_delta push — while fresh, snapshots
	 *  use the slower STREAMING_SNAPSHOT_INTERVAL_MS cadence. */
	private lastDeltaAt = 0;
	private snapshotDueAt = 0;
	private sessionsTimer: ReturnType<typeof setTimeout> | null = null;
	private version = 0;
	/** Snapshot revision counter (see emitSnapshotNow / protocol snapshot_delta). */
	private snapRev = 0;
	/** Messages array as of the last emitted snapshot/delta — identity-walked
	 *  against the current array to detect append-only growth. */
	private emittedMessages: UiMessage[] | null = null;
	private emittedTodo: UiState["engineeringTodo"] = null;
	/** Conversation whose messages emittedMessages belongs to. A conversation
	 *  switch (set_cwd / new_chat / switch_*) must fall back to a FULL snapshot:
	 *  two empty conversations have identical (empty) arrays, so the identity
	 *  walk alone would misread the switch as "nothing changed" → delta. */
	private emittedConvId: string | null = null;
	/** snapRev value at which emittedMessages was captured. */
	private emittedRev = 0;
	/**
	 * Per-conversation serialization caches (stable message ids, UiMessage
	 * object cache, message-array signature, queue counts) live inside each
	 * Conversation — see Conversation above.
	 */
	private disposed = false;
	/** pi-config readiness check, cached briefly so 60ms snapshots don't hit disk. */
	private piConfig!: PiConfigProbe; // 构造函数里创建（需要 agentDir）

	private constructor(
		clientId: string,
		cwd: string,
		agentDir: string,
		stateStore: ClientStateStore,
		thinkingDurationStore: ThinkingDurationStore,
		knowledgeWiki?: WikiService,
	) {
		this.clientId = clientId;
		this.knowledgeWorkspaces = new ProjectWorkspaceStore(resolve(process.env.PI_WEB_WORKSPACES_FILE || join(stateStore.dataDir, "project-workspaces.json")));
		this.knowledgeLibrary = new KnowledgeLibrary(stateStore.dataDir);
		this.knowledgeWiki = knowledgeWiki ?? new WikiService(join(stateStore.dataDir, "wiki"));
		ClientSession.liveClients.set(clientId, this);

		this.cwd = cwd;
		this.agentDir = agentDir;
		this.piConfig = new PiConfigProbe(agentDir);
		this.stateStore = stateStore;
		this.executionTraces = new ExecutionTraceRegistry(join(stateStore.dataDir, "traces"), error => this.emitNotice("warning", `Trace 持久化已降级为内存模式：${error}`));
		this.sessionExports = new SessionExportService(stateStore.dataDir);
		this.thinkingDurationStore = thinkingDurationStore;
		this.settingsSvc = new SettingsService({
			clientId,
			stateStore,
			emit: (msg) => this.emit(msg),
			flushSnapshot: () => this.flushSnapshot(),
			isDisposed: () => this.disposed,
			getSession: () => this.session,
			cwd: () => this.cwd,
			agentDir: () => this.agentDir,
			isStreaming: () => this.session.isStreaming,
			reloadSession: async () => {
				const session = this.session;
				await reloadSession(session);
				// reload() 会把 custom 工具重新加回活跃集——重放终端开关。

				if (this.session === session) await this.pushSlashCommands();
			},

			effectiveSystemPrompt: () => this.effectiveSystemPrompt(),
		});

		this.modelAdmin = new ModelAdminService({
			agentDir,
			emit: (msg) => this.emit(msg),
			flushSnapshot: () => this.flushSnapshot(),
			isDisposed: () => this.disposed,
			modelRuntime: () => this.runtime.services.modelRuntime,
			sources: () => this.sources,
			invalidatePiConfig: () => {
				this.piConfig.invalidate();
			},
			pushModels: async () => this.listModels(),
		});
		// Prune dead background tasks every 30s (only spawns netstat/lsof while
		// the list is non-empty). unref: must not keep the process alive.
	}

	static async create(
		clientId: string,
		cwd: string,
		stateStore: ClientStateStore,
		thinkingDurationStore: ThinkingDurationStore,
		wiki = false,
		knowledgeWiki?: WikiService,
	): Promise<ClientSession> {
		const agentDir = process.env.PI_CODING_AGENT_DIR ?? getAgentDir();

		const cs = new ClientSession(clientId, cwd, agentDir, stateStore, thinkingDurationStore, knowledgeWiki);
		cs.wikiClient = wiki;
		const conversationId = cs.nextConversationId();
		const runtime = await createAgentSessionRuntime(cs.makeRuntimeFactory(false, undefined, wiki), {
			cwd,
			agentDir,
			// Ordinary clients resume the most recent session. Detached Wiki
			// clients start in their separate persistent directory without loading ordinary history. The SDK default
			// per-project dir (<agentDir>/sessions/--<cwd>--/, shared with the
			// pi CLI/TUI) — or start a fresh one on first visit.
			sessionManager: wiki ? SessionManager.create(cwd, cs.wikiChats.directory(cwd)) : cs.resumeHandoff(SessionManager.continueRecent(cwd)),
		});
		// The first conversation also seeds the shared
		// ModelRuntime that every later conversation reuses.
		cs.sharedModelRuntime = runtime.services.modelRuntime;
		const conv = cs.makeConversation(runtime, conversationId);
		conv.wiki = wiki;
		cs.convs.set(conv.id, conv);
		cs.activeId = conv.id;
		await cs.bindSession();
		cs.handoffs.listeners.add(cs.handoffSettingsChanged);
		cs.handoffs.peers.add(cs.peerBlocksHandoff);
		return cs;
	}

	/**
	 * Factory for cwd-bound runtimes. All conversations share ONE ModelRuntime
	 * (the model choice is client-wide), so later conversations reuse the
	 * instance created with the first one.
	 */
	private makeRuntimeFactory(refreshResources = false, state?: Pick<AgentSession, "model" | "thinkingLevel">, wiki = false): CreateAgentSessionRuntimeFactory {
		return async ({ cwd, sessionManager }) => {
			// 注册该工作区的扩展代码目录，使 /restart 与 reload 能刷新其模块缓存（issue #64）。
			registerExtensionModuleScope(join(this.agentDir, "extensions"));
			registerExtensionModuleScope(join(this.agentDir, "npm"));
			registerExtensionModuleScope(join(cwd, ".pi", "extensions"));
			registerExtensionModuleScope(join(cwd, ".pi", "npm"));
			const settings = conversationSettings(cwd, this.agentDir);
			const executionTrace = this.executionTraces.forSession(sessionManager.getSessionId());
			const extensionFactories = nativeToolExtensions();
			extensionFactories.push({ name: "pi-harness-edit-diagnostics", replaceable: false, factory: editDiagnostics });
			extensionFactories.push({ name: "pi-harness-tool-loop-guard", replaceable: false, factory: toolLoopGuard });
			if (executionTrace) extensionFactories.push({ name: "pi-harness-execution-trace", replaceable: false, factory: createExecutionTraceExtension(executionTrace) });
			if (!wiki) {
				extensionFactories.push({ name: "pi-harness-handoff-context", replaceable: false, factory: handoffContextExtension });
				extensionFactories.push({ name: "pi-harness-engineering-todo", replaceable: false, factory: engineeringTodoExtension(sessionManager, () => this.scheduleSnapshot()) });
				extensionFactories.push({ name: "pi-harness-request-history", replaceable: false, factory: sessionRequestHistory });
				const owner = () => [...this.convs.values()].find(item => item.session.sessionManager === sessionManager);
				extensionFactories.push(knowledgeExtension({
					getContext: () => owner()?.knowledge.active,
					sourceState: () => this.knowledgeSourceState(),
					skillFiles: () => owner()?.session.resourceLoader.getSkills().skills.map(skill => skill.filePath) ?? [],
					parent: () => {
						const session = owner()?.session;
						if (!session?.model) throw new Error("Knowledge parent model unavailable");
						return { model: session.model, thinkingLevel: session.thinkingLevel, modelRuntime: session.modelRuntime, agentDir: this.agentDir };
					},
					recordEvidence: evidence => sessionManager.appendCustomEntry(KNOWLEDGE_EVIDENCE_ENTRY, { sessionId: sessionManager.getSessionId(), evidence }),
					wiki: this.knowledgeWiki,
				}));
				extensionFactories.push({ name: "background-bash", replaceable: true, factory: backgroundBash(sessionManager, settings, () => this.scheduleSnapshot(), view => executionTrace?.backgroundCommand(view), { clientId: this.clientId, conversationId: () => [...this.convs.values()].find(item => item.session.sessionManager === sessionManager && !item.wiki)?.id }) });
				if (process.env.PI_EMBEDDED_BROWSER === "1" && process.send) extensionFactories.push({
					name: "pi-harness-browser", factory: embeddedBrowser(this.clientId, global => {
						const conv = [...this.convs.values()].find(item => item.session.sessionManager === sessionManager && !item.wiki);
						return conv && (global || this.activeId === conv.id) ? conv.id + "/" + sessionManager.getSessionId() : undefined;
					}),
				});
				extensionFactories.push({
					name: "pi-harness-desktop",
					factory: pi => {
						if (desktopSupported()) desktopControl(sessionManager, readDesktopDefault)(pi);
					},
				});
			}
			const services = await createAgentSessionServices({
				cwd,
				agentDir: this.agentDir,
				modelRuntime: this.sharedModelRuntime,
				settingsManager: settings,
				resourceLoaderOptions: { ...engineeringResources(wiki ? "wiki" : "normal", undefined, { cwd, agentDir: this.agentDir }), extensionFactories },
			});
			services.modelRuntime = withReasoningEnabled(withOutputTokenFloor(services.modelRuntime, process.env, {
				metadata: model => this.sources?.outputBudgetMetadata(model.provider, model.id),
				onBudget: (_model, decision, options) => {
					if (options?.sessionId) this.executionTraces.recordOutputBudget(options.sessionId, decision);
				},
				reserveAutomaticAction: (_model, options) => {
					const conv = [...this.convs.values()].find(item => item.session.sessionId === options?.sessionId);
					return conv?.runRecovery?.reserveAutomaticAction("invalid-budget") ?? false;
				},
			}));
			if (!this.sources) {
				this.sources = modelSourcesFor(this.stateStore.dataDir, this.agentDir);
				this.sourceUnbind = await this.sources.bind(services.modelRuntime,
					() => [...this.convs.values()].some(c => c.session.isStreaming || isRecovering(c.recovery)),
					() => { if (this.convs.size && !this.disposed) { void this.listModels(); void this.modelAdmin.listModelsConfig(); this.flushSnapshot(); } });
			}
			// A second native reload invalidates the process-wide extension factory cache.
			if (refreshResources) { await services.resourceLoader.reload(); refreshResources = false; }
			const sessionServices = executionTrace ? { ...services, modelRuntime: withSummaryTrace(services.modelRuntime, executionTrace) } : services;
			const created = await createAgentSessionFromServices({ services: sessionServices, sessionManager, model: state?.model, thinkingLevel: state?.thinkingLevel,
				customTools: !wiki && needsHandoffRead(sessionManager) ? [handoffReadToolDefinition] : undefined });
			attachAutomaticThinking(created.session, { dataDir: this.stateStore.dataDir, sources: this.sources, trace: executionTrace, changed: () => this.scheduleSnapshot() });
			return { ...created, services, diagnostics: services.diagnostics };
		};
	}

	private get handoffs() { return handoffStore(this.stateStore.dataDir); }
	private readonly handoffRequests = new WeakMap<Conversation, { focus: string; manual: boolean; settled: boolean; sessionId: string }>();
	private readonly handoffControllers = new WeakMap<Conversation, AbortController>();
	private readonly drainingHandoffs = new Set<Conversation>();
	private readonly archivePages = new WeakMap<AgentSession, number>();
	private readonly lastHandoffAttempt = new WeakMap<AgentSession, string>();
	private readonly archivedMessages = new WeakMap<AgentSession, UiMessage[]>();

	configureHandoff(enabled: boolean, thresholdPercent: number) {
		if (this.activeIsWiki) return;
		this.handoffs.configure(enabled, thresholdPercent);
	}

	private readonly handoffSettingsChanged = () => {
		if (!this.handoffs.settings.enabled) for (const conv of this.convs.values()) {
			if (this.handoffRequests.get(conv)?.manual) continue;
			this.handoffControllers.get(conv)?.abort();
			this.handoffRequests.delete(conv);
		}
		if (!this.disposed && this.convs.size) this.flushSnapshot();
	};

	private readonly peerBlocksHandoff = (file: string) => [...this.convs.values()].some(conv =>
		conv.session.sessionFile === file && !this.canHandoff(conv));

	reevaluateHandoff() {
		for (const conv of this.convs.values()) if (this.handoffRequests.has(conv)) setImmediate(() => void this.tryHandoff(conv));
	}


	private handoffSelectionKey(cwd: string) { return JSON.stringify([this.agentDir, this.clientId, cwd]); }

	private resumeHandoff(manager: SessionManager) {
		const selected = this.handoffs.selected(this.handoffSelectionKey(manager.getCwd()));
		const file = selected && dirname(selected) === manager.getSessionDir() ? selected : manager.getSessionFile();
		if (!file) return manager;
		const active = this.handoffs.active(file);
		if (active === manager.getSessionFile()) return manager;
		if (!existsSync(active) || !statSync(active).size) throw Error("Committed handoff session is missing");
		return SessionManager.open(active, manager.getSessionDir(), manager.getCwd());
	}

	loadHandoffHistory(msg: Extract<ClientMessage, { type: "load_handoff_history" }>) {
		const conv = this.conv, file = conv.session.sessionFile;
		if (!file || conv.id !== msg.conversationId || conv.session.sessionId !== msg.sessionId || msg.loaded !== (this.archivePages.get(conv.session) ?? 1) || msg.loaded >= this.handoffs.ancestors(file).length) return;
		this.archivePages.set(conv.session, msg.loaded + 1);
		this.archivedMessages.delete(conv.session);
		this.flushSnapshot(true);
	}

	private archiveState(conv: Conversation) {
		const file = conv.session.sessionFile;
		if (conv.wiki || !file) return undefined;
		const links = this.handoffs.ancestors(file);
		const pending = this.handoffRequests.has(conv);
		const unresolved = this.drainingHandoffs.has(conv) ? [] : this.handoffs.pending(this.clientId, file).filter(input => input.status === "delivering");
		const uncertain = unresolved.length;
		if (!links.length && !pending && !uncertain) return undefined;
		return { conversationKey: createHash("sha256").update(links[0]?.source ?? file).digest("hex"), version: links.length, uncertain, uncertainRequestId: unresolved[0]?.requestId, loaded: Math.min(links.length, this.archivePages.get(conv.session) ?? 1), pending };
	}

	private archiveFor(conv: Conversation): UiMessage[] {
		const cached = this.archivedMessages.get(conv.session);
		if (cached) return cached;
		const messages: UiMessage[] = [];
		const file = conv.session.sessionFile;
		if (file) for (const segment of this.handoffs.ancestors(file).slice(-(this.archivePages.get(conv.session) ?? 1))) {
			try {
				if (!existsSync(segment.source)) {
					messages.push({ archived: true, id: segment.tx + "-missing", role: "custom", customType: "handoff-error", timestamp: 0, content: [{ type: "text", text: "缺少交接历史文件 / Archived transcript missing" }] });
					continue;
				}
				const manager = SessionManager.open(segment.source);
				manager.branch(segment.leaf);
				for (const entry of manager.buildSessionProjection().entries) {
					for (const item of entry.messages) {
						const message = serializeMessage(item, messages.length + 1);
						if (message) messages.push({
							...message, archived: true, id: segment.tx + "-" + message.id,
							toolCallId: message.toolCallId && segment.tx + "-" + message.toolCallId,
							content: message.content.map(block => block.type === "toolCall" ? { ...block, id: segment.tx + "-" + block.id } : block),
						});
					}
				}
				const markdown = this.handoffs.markdown(segment);
				messages.push({ archived: true, id: segment.tx, timestamp: statSync(segment.target).birthtimeMs, role: "custom", customType: "pi-harness:handoff", content: [{ type: "text", text: markdown }] });
			} catch { messages.push({ archived: true, id: segment.tx + "-error", role: "custom", customType: "handoff-error", timestamp: 0, content: [{ type: "text", text: "交接历史读取失败 / Archive unavailable" }] }); }
		}
		this.archivedMessages.set(conv.session, messages);
		return messages;
	}

	private observeHandoffUsage(conv: Conversation, settled: boolean) {
		const request = this.handoffRequests.get(conv);
		if (conv.wiki || request?.manual || !this.handoffs.settings.enabled) return;
		const usage = conv.session.getContextUsage()?.percent;
		if (usage == null || usage < this.handoffs.settings.thresholdPercent) {
			this.handoffRequests.delete(conv);
			return;
		}
		this.handoffRequests.set(conv, { focus: "", manual: false, settled, sessionId: conv.session.sessionId });
	}

	private canHandoff(conv: Conversation) {
		const s = conv.session;
		return !this.disposed && !this.quiesceBlocked() && this.convs.get(conv.id) === conv && !conv.wiki && !conv.rebuilding && !needsHandoffRead(s.sessionManager)
			&& !this.creatingConversation && !this.openingHistory && !this.restartingSession && !this.submitting.has(conv)
			&& s.isIdle && !s.isCompacting && !s.isRetrying && !conv.runRecovery?.pending && !isRecovering(conv.recovery)
			&& !conv.webUi.hasPendingDialog() && !conv.tree?.busy && !conv.tree?.externallyModified
			&& !conv.queueSteering.length && !conv.queueFollowUp.length && !conv.knowledge.active && !conv.knowledge.pending.length
			&& !hasRunningCommand(s.sessionManager) && !remoteAssociation(s.sessionManager)
			&& !hasPendingDelegate(s.sessionManager.getBranch());
	}

	private async tryHandoff(conv: Conversation) {
		const request = this.handoffRequests.get(conv);
		const source = conv.session, file = source.sessionFile, leaf = source.sessionManager.getLeafId();
		if (!request || !request.settled || !file || !leaf || request.sessionId !== source.sessionId || this.handoffs.busy.has(file) || !this.canHandoff(conv)) return;
		const eligible = () => request.manual || (this.handoffs.settings.enabled && (source.getContextUsage()?.percent ?? -1) >= this.handoffs.settings.thresholdPercent);
		if (!eligible()) { this.handoffRequests.delete(conv); return; }
		const peersIdle = () => ![...this.handoffs.peers].some(blocks => blocks !== this.peerBlocksHandoff && blocks(file));
		if (!peersIdle() || this.handoffs.hasPendingInput(file)) return;
		const userEntry = source.sessionManager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "user");
		if (!request.manual && (!userEntry || this.lastHandoffAttempt.get(source) === userEntry.id)) {
			this.handoffRequests.delete(conv);
			return;
		}
		if (userEntry) this.lastHandoffAttempt.set(source, userEntry.id);
		if (this.handoffs.active(file) !== file || !existsSync(file)) { this.handoffRequests.delete(conv); return; }
		const sourceSize = statSync(file).size;
		const sourceModel = source.model;
		const controller = new AbortController();
		this.handoffControllers.set(conv, controller);
		this.handoffs.busy.add(file);
		const tx = randomUUID(), directory = join(this.handoffs.directory, tx);
		let runtime: AgentSessionRuntime | undefined, committed = false;
		try {
			this.emit({ type: "notice", conversationId: conv.id, level: "info", text: "正在整理上下文…" });
			const release = await this.sources?.acquire(source.modelRuntime);
			let markdown: string;
			try {
				const model = source.routedModel?.model ?? source.model;
				if (model && this.sources && !this.sources.accepts(source.modelRuntime, model.provider, model.id)) throw Error("Model source unavailable");
				markdown = await summarizeHandoff(source, request.focus, controller.signal, this.executionTraces.forSession(source.sessionId), conv.id);
			} finally { release?.(); }
			mkdirSync(directory, { recursive: true, mode: 0o700 });
			const target = join(directory, "session.jsonl");
			const manager = stageHandoff(target, source.sessionManager.getSessionDir(), conv.cwd, markdown, { sessionId: source.sessionId, leafId: leaf });
			const todo = todoProjection(source.sessionManager);
			const list = todo.current || todo.resumable;
			if (list) manager.appendCustomEntry("pi-harness:handoff-todo", { source: source.sessionId, leaf, list });
			if (source.model) manager.appendModelChange(source.model.provider, source.model.id);
			manager.appendThinkingLevelChange(source.thinkingLevel);
			manager.appendSessionInfo(conv.title);
			runtime = await createAgentSessionRuntime(this.makeRuntimeFactory(false, source), { cwd: conv.cwd, agentDir: this.agentDir, sessionManager: manager });
			validateHandoffWindow(runtime.session, markdown);
			controller.signal.throwIfAborted();
			if (!eligible() || !peersIdle() || !this.canHandoff(conv) || conv.session !== source || source.model !== sourceModel || statSync(file).size !== sourceSize || source.sessionManager.getLeafId() !== leaf) throw Error("Source session changed");
			this.handoffs.commit({ source: file, target, leaf, tx }, markdown, this.activeId === conv.id ? this.handoffSelectionKey(conv.cwd) : undefined);
			committed = true;
			const previous = conv.runtime;
			conv.unsubscribe?.();
			conv.tree?.dispose();
			conv.tree = undefined;
			conv.treeProjectionRevision = undefined;
			conv.uiMessageCache.clear();
			conv.runtime = runtime;
			await this.bindSession(conv);
			await previous.dispose();
			this.invalidateLists();
			this.emitConversations();
		} catch (error) {
			this.emit({ type: "notice", conversationId: conv.id, level: "warning", text: "上下文交接：" + String(error) });
		} finally {
			if (!committed) {
				await runtime?.dispose();
				rmSync(directory, { recursive: true, force: true });
			}
			this.handoffs.busy.delete(file);
			this.handoffControllers.delete(conv);
			this.handoffRequests.delete(conv);
			this.flushSnapshot(true);
			await this.drainHandoff(conv);
		}
	}

	private async drainHandoff(conv: Conversation) {
		const path = conv.session.sessionFile;
		if (this.disposed || !path || this.conv !== conv || this.handoffs.busy.has(path) || this.drainingHandoffs.has(conv)) return;
		this.drainingHandoffs.add(conv);
		try {
			const pending = () => this.handoffs.pending(this.clientId, path);
			for (let input = pending()[0]; input?.status === "queued"; input = pending()[0]) {
				const current = input;
				if (this.conv !== conv || conv.session.sessionFile !== path) break;
				this.handoffs.claim(input);
				const attachments = current.attachments?.map((item, index) => {
					const excerpt = current.frozenExcerpts?.[index];
					return typeof excerpt === "string" ? restoreFrozenAttachment(item, excerpt) : item;
				});
				await this.deliverAcceptedPrompt(current.text, attachments, current.queue, current.requestId, undefined, result => {
					if (result.ok) this.handoffs.finish(current);
					else this.emit({ type: "notice", conversationId: conv.id, level: "warning", text: "交接消息待核对：" + current.text });
				}, undefined, true);
				this.flushSnapshot();
			}
		} finally {
			this.drainingHandoffs.delete(conv);
			if (this.handoffs.pending(this.clientId, path).some(input => input.status === "delivering")) this.flushSnapshot();
		}
	}

	private nextConversationId(): string {
		return `c${++this.convSeq}`;
	}

	/** Wrap a fresh runtime as a new conversation record. */
	private makeConversation(
		runtime: AgentSessionRuntime,
		id: string,
	): Conversation {
		return {
			id,
			knowledge: emptyKnowledgeState(),
			recovery: {},
			webUi: new WebUIContext(msg => this.emit(msg), id, () => `${runtime.cwd} · ${this.convs.get(id)?.title ?? conversationTitle(runtime.session)}`),
			title: runtime.session.sessionManager.getSessionName() || conversationTitle(runtime.session),

			runtime,
			session: runtime.session,
			cwd: runtime.cwd,
			createdAt: Date.now(),
			// A brand-new conversation is not yet in the running list — it enters
			// only when it is displaced to the background while still streaming.
			listed: false,
			promptedSinceActive: false,
			lastActiveAt: Date.now(),
			lastSdkEventAt: Date.now(),
			lastTaskEndedAt: undefined,
			stallNoticed: false,
			runningToolNames: new Map(),
			toolsExecutedSincePrompt: false,
			toolTextContinues: 0,
			toolRanSinceContinue: false,

			deltaSeq: 0,
			thinkingTimings: new ThinkingTimings(),
			msgIds: new Map(),
			nextMsgId: 1,
			userSeqByTs: new Map(),
			userSeqByKey: new Map(),
			uiMessageCache: new Map(),
			lastMessagesArray: [],
			queueSteering: [],
			queueFollowUp: [],
			toolStartTimes: new Map(),

		};
	}

	/** Summaries of conversations currently streaming — captured at shutdown
	 *  so the next attach can tell the user their run was interrupted. */
	streamingSummaries(): { title: string; cwd: string }[] {
		const out: { title: string; cwd: string }[] = [];
		for (const conv of this.convs.values()) {
			if (conv.session.isStreaming) out.push({ title: conv.title, cwd: conv.cwd });
		}
		return out;
	}

	/** Tell the user about runs lost to the last server restart (once). */
	notifyInterrupted(
		list: { title: string; cwd: string; at: number }[] | undefined,
	): void {
		if (!list || list.length === 0) return;
		const names = list
			.map((r) => `「${r.title}」（${r.cwd}）`)
			.join("、");
		this.pendingNotices.push({
			type: "notice",
			level: "warning",
			text: `上次服务重启时有 ${list.length} 个进行中的对话被中断：${names}。可在历史对话中恢复继续。`,
		});
	}

	/** Add a socket to this client's broadcast set; flushes buffered startup notices. */
	attachSink(send: (msg: ServerMessage) => void): void {
		this.sinks.add(send);
		this.idleSince = 0;
		setImmediate(() => void this.drainHandoff(this.conv));
		for (const result of this.recalledQueues.values()) send(result);

		this.providerAuth.replay();
		for (const conv of this.convs.values()) {
			conv.webUi.replayDialogs(send);
			conv.webUi.replayTitle(send);
			send({ type: "widgets", conversationId: conv.id, widgets: conv.webUi.snapshot() });
			send({ type: "statuses", conversationId: conv.id, statuses: conv.webUi.statusSnapshot() });
		}
		for (const conv of this.convs.values()) if (conv.stallNoticed && conv.session.isStreaming) send({ type: "agent_silence", conversationId: conv.id, phase: "silent", since: conv.lastSdkEventAt, activity: conv.runningToolNames.size ? "tool" : "model" });
		for (const msg of this.pendingNotices) send(msg);
		this.pendingNotices = [];
		// Replay current extension widgets (setWidget may have fired during
		// session creation, before any socket was attached).

		// Reconnect: push the current project's running-conversation list so the
		// left panel shows every background chat (a fresh socket never got the
		// newChat/switch pushes).
		this.emitConversations();
		// Reconnect: same for the slash-command catalog (the picker needs it even
		// before the client asks).
		void this.pushSlashCommands();
		// Reconnect: push the remembered goal prefs (model choice, rounds cap,
		// locked) so the goal bar restores them on reload — "全局记忆".

		// Reconnect: push the settings panel state (prompt text/mode, skill &
		// extension toggles, saved presets).
		this.pushSettings();
		// Reconnect: push the background-task list — it must survive reconnects
		// and outlive the conversation that started the tasks.
		// PTYs are workspace-owned and outlive both sockets and conversations.
		this.pushTerminals();
	}

	detachSink(send: (msg: ServerMessage) => void): void {
		this.sinks.delete(send);
		// PTYs intentionally survive a socket drop: they are owned by the project
		// workspace, so they can be inspected after reconnecting (or from another
		// tab). Only an explicit close or server shutdown kills them.
		if (this.sinks.size === 0) {
			this.idleSince = Date.now();
			this.files.unwatchDir();
		}
	}

	/** ms epoch since the last socket detached (0 while attached). */
	private idleSince = Date.now();

	/** True when nothing is attached or running, so the session can be rebuilt on demand. */
	isEvictable(now: number, idleMs: number): boolean {
		return isClientEvictable({
			socketCount: this.sinks.size,
			idleSince: this.idleSince,
			streamingConversations: this.activeConversations(),
			queuedMessages: this.pendingMessages(),
			liveTerminals: this.terminalRegistry.liveCount(),
			switchingWorkspace: this.cwdSwitchRunning,
			disposed: this.disposed,
		}, now, idleMs);
	}

	/** Broadcast to every connected socket of this client. */
	private imageCatalogRevision = 0;
	private emit(msg: ServerMessage): void {
		if (["models", "models_config", "provider_auth", "reload_status", "native_mcp_result"].includes(msg.type)) this.imageCatalogRevision++;
		if (this.disposed) return;
		for (const sink of [...this.sinks]) sink(msg);
	}

	private notifyExtensionDiagnostics(conv: Conversation): void {
		const result = conv.session.resourceLoader.getExtensions();
		const notices: ServerMessage[] = [
			...result.errors.map(({ path, error }) => ({ type: "notice" as const, conversationId: conv.id, level: "error" as const, text: `${path}: ${error}` })),
			...(result.warnings ?? []).map(({ path, warning }) => ({ type: "notice" as const, conversationId: conv.id, level: "warning" as const, text: `${path}: ${warning}` })),
		];
		for (const notice of notices) {
			if (this.sinks.size) this.emit(notice); else this.pendingNotices.push(notice);
		}
	}

	private runtimeFallbackMessages = new WeakMap<AgentSessionRuntime, string | undefined>();
	private notifyRuntimeDiagnostics(conv: Conversation): void {
		const notices: ServerMessage[] = conv.runtime.takeUnreportedDiagnostics()
			.filter(diagnostic => diagnostic.type !== "info")
			.map(diagnostic => ({ type: "notice", conversationId: conv.id, level: diagnostic.type, text: diagnostic.message }));
		const fallback = conv.runtime.modelFallbackMessage;
		if (fallback && this.runtimeFallbackMessages.get(conv.runtime) !== fallback) {
			notices.push({ type: "notice", conversationId: conv.id, level: "warning", text: fallback });
		}
		this.runtimeFallbackMessages.set(conv.runtime, fallback);
		for (const notice of notices) {
			if (this.sinks.size) this.emit(notice); else this.pendingNotices.push(notice);
		}
	}

	/** (Re)attach event plumbing to the ACTIVE conversation's session. */
	private boundUiSessions = new WeakSet<AgentSession>();
	private async bindSession(conv = this.conv): Promise<void> {
		if (this.disposed || this.convs.get(conv.id) !== conv) return;
		if (conv.session !== conv.runtime.session) {
			conv.knowledge.active = undefined;
			conv.knowledge.pending = [];
			conv.knowledge.evidence.clear();
			conv.knowledge.evidenceOrder = [];
			conv.knowledge.nativeSteering = [];
			conv.knowledge.nativeFollowUp = [];
			this.refreshKnowledgeQueue(conv);
		}
		conv.runRecovery?.dispose();
		conv.unsubscribe?.();
		if (conv.session !== conv.runtime.session) {
			this.sessionExports.invalidate(conv.id);
			conv.webUi.dispose();
			conv.webUi = new WebUIContext(msg => this.emit(msg), conv.id, () => `${conv.cwd} · ${conv.title}`);
		}
		conv.session = conv.runtime.session;
		this.notifyRuntimeDiagnostics(conv);
		conv.tree ??= new SessionTreeController({
			conversationId: conv.id, runtime: () => conv.runtime,
			active: () => this.activeId === conv.id && this.convs.get(conv.id) === conv,
			admitted: () => !this.quiesceBlocked(),
			activeSessionFile: path => this.handoffs.active(path),
			emit: message => this.emit(message),
			changed: () => { this.scheduleSnapshot(); this.scheduleSessionsRefresh(); },
			replaced: async () => { conv.treeProjectionRevision = undefined; conv.uiMessageCache.clear(); conv.title = conv.runtime.session.sessionManager.getSessionName() || conversationTitle(conv.runtime.session); await this.bindSession(conv); this.invalidateLists(); this.flushSnapshot(true); },
			summary: operation => { conv.recovery = { ...conv.recovery, branch: operation, summary: !operation && conv.recovery.summary?.source === "branchSummary" ? undefined : conv.recovery.summary }; this.flushSnapshot(); },
		});
		conv.tree.bindFile();


		if (!this.boundUiSessions.has(conv.session)) {
			this.boundUiSessions.add(conv.session);
			this.notifyExtensionDiagnostics(conv);
			const session = conv.session;
			const reload = session.reload.bind(session);
			session.reload = async options => {
				this.snapshotStats.delete(session);
				conv.webUi.dispose();
				conv.webUi = new WebUIContext(msg => this.emit(msg), conv.id, () => `${conv.cwd} · ${conv.title}`);
				await reload({ ...options, beforeSessionStart: async () => {
					session.extensionRunner.setUIContext(conv.webUi, "rpc");
					await options?.beforeSessionStart?.();
				} });
				this.snapshotStats.delete(session);
				this.notifyExtensionDiagnostics(conv);
			};
		}

		const runtime = conv.runtime;
		const session = conv.session;
		await bindCacheWarming(session, this.agentDir, () => this.scheduleSnapshot());
		await session.bindExtensions({
			mode: "rpc",
			uiContext: conv.webUi,
			onError: (err) => {
				this.emit({ type: "notice", conversationId: conv.id, level: "error", text: err.error });
			},
		});
		if (this.disposed || this.convs.get(conv.id) !== conv || conv.session !== session) {
			// An async session_start may finish after the first shutdown.
			// Dispose the captured runtime again to release those late resources.
			await runtime.dispose();
			return;
		}

		conv.runRecovery = new RunRecoveryCoordinator(session, {
			afterRecovery: () => { if (this.handoffRequests.has(conv)) setImmediate(() => void this.tryHandoff(conv)); },
			current: () => !this.disposed && this.convs.get(conv.id) === conv && conv.runtime === runtime && conv.session === session,
			admitted: () => !this.quiesceBlocked() && !conv.rebuilding && !isRecovering(conv.recovery) && !conv.tree?.busy && !conv.tree?.externallyModified && !conv.runningToolNames.size,
			changed: () => { conv.uiMessageCache.clear(); conv.tree?.refresh(); this.scheduleSnapshot(); this.scheduleSessionsRefresh(); },
			interrupt: () => this.interruptRun(conv, "检测到重复输出，已中止"),
			verifyEdit: async () => { await conv.tree?.waitForVerification(false); },
			writable: () => { try { conv.tree?.assertWritable(); return true; } catch { return false; } },
			prepare: async () => {
				await waitForSessionReload(session);
				await conv.tree?.waitForVerification(false);
				await flushPromptReload(session);
				if (promptReloadStatus(session).reloadError) throw new Error("Native prompt reload failed");
				const release = await this.sources?.acquire(session.modelRuntime);
				if (session.model && this.sources && !this.sources.accepts(session.modelRuntime, session.model.provider, session.model.id)) { release?.(); throw new Error("当前模型来源不可用"); }
				return release ?? (() => {});
			},
			toolText: () => this.continueAfterToolText(conv),
		});
		const unsubscribe = conv.session.subscribe((event) => {
			if (conv.session !== session || conv.runtime !== runtime) return;
			const finishTrace = event.type === "agent_settled" ? () => {} : this.executionTraces.beginHost(session.sessionId, "onEvent");
			try { this.onEvent(conv, event); }
			finally { finishTrace(); }
		});
		conv.unsubscribe = unsubscribe;
		this.scheduleSnapshot();
		conv.webUi.refresh();
		this.startWidgetsTimer();
		this.startStallTimer();
		if (conv.session.sessionFile && this.handoffs.pending(this.clientId, conv.session.sessionFile).length) setImmediate(() => void this.drainHandoff(conv));

	}

	/** Poll extension widgets so TUI-only overlays (e.g. rpiv-todo) stay live. */
	private startWidgetsTimer(): void {
		if (this.disposed || this.widgetsTimer) return;
		this.widgetsTimer = setInterval(() => {
			if (!this.disposed) for (const conv of this.convs.values()) conv.webUi.refresh();
		}, WIDGET_REFRESH_MS);
	}

	/** Report a quiet model or tool as conversation-scoped state. The WebSocket
	 * heartbeat is separate: a live socket does not imply a live model request. */
	private startStallTimer(): void {
		if (this.disposed || this.stallTimer || STALL_NOTIFY_MS === 0) return;
		this.stallTimer = setInterval(() => {
			if (this.disposed) return;
			const now = Date.now();
			for (const conv of this.convs.values()) {
				if (
					!isRecovering(conv.recovery) &&
					!conv.stallNoticed &&
					conv.session.isStreaming &&
					now - conv.lastSdkEventAt > STALL_NOTIFY_MS
				) {
					conv.stallNoticed = true;
					this.emit({ type: "agent_silence", conversationId: conv.id, phase: "silent", since: conv.lastSdkEventAt, activity: conv.runningToolNames.size ? "tool" : "model" });
				}
			}
		}, 30_000);
	}

	/** Cancel a tool's watchdog — called when the tool finishes normally. */

	/** Cancel every watchdog of a conversation (removeConversation / dispose). */

	private onEvent(conv: Conversation, event: AgentSessionEvent): void {
		if (event.type !== "message_update") this.snapshotStats.delete(conv.session);
		if (event.type === "turn_end" || event.type === "compaction_end") this.observeHandoffUsage(conv, false);
		if (event.type === "compaction_start") this.executionTraces.forSession(conv.session.sessionId)?.recordCompactionConfig(conv.session.settingsManager.getCompactionSettings(conv.session.model));
		if (event.type === "agent_start" || event.type === "compaction_start" || event.type === "compaction_end") this.executionTraces.forSession(conv.session.sessionId)?.observe(event, conv.id);
		const contextTokens = event.type === "compaction_start" ? conv.session.getContextUsage()?.tokens ?? undefined : event.type === "compaction_end" && event.result ? conv.session.messages.reduce((total, message) => total + estimateTokens(message), 0) : undefined;
		conv.recovery = recoveryEvent(conv.recovery, event, Date.now(), contextTokens);
		conv.runRecovery?.observe(event);
		if (event.type === "agent_settled" || event.type === "message_end") conv.tree?.refresh();

		// Background cache usage updates accounting without implying progress on a user task.
		if (event.type === "entry_appended" && event.entry.type === "usage" && event.entry.kind === "cache_warm") {
			this.scheduleSnapshot(); this.scheduleSessionsRefresh(); return;
		}
		// Any SDK event proves the run is alive — feeds the stall watchdog below.
		if (conv.stallNoticed) this.emit({ type: "agent_silence", conversationId: conv.id, phase: "active", since: Date.now(), activity: conv.runningToolNames.size ? "tool" : "model" });
		conv.lastSdkEventAt = Date.now();
		conv.stallNoticed = false;
		switch (event.type) {
			case "bash_execution_update": {
				if (event.id) {
					this.emit({
						type: "tool_delta",
						conversationId: conv.id,
						seq: ++conv.deltaSeq,
						toolCallId: event.id,
						toolName: "bash",
						delta: event.delta,
					});
				}
				break;
			}
			case "tool_execution_start": {
				this.emit({
					type: "tool_status", conversationId: conv.id, parentToolCallId: event.parentToolCallId,
					toolCallId: event.toolCallId, toolName: event.toolName, isError: false, running: true,
					...(event.parentToolCallId ? {
						skill: identifySkillRead(event.toolName, event.args, conv.cwd, conv.session.resourceLoader.getSkills().skills),
						argumentsText: JSON.stringify(event.args)?.slice(0, 20_000),
					} : {}),
				});
				conv.runningToolNames.set(event.toolCallId, event.toolName);
				conv.toolsExecutedSincePrompt = true;
				conv.toolRanSinceContinue = true;
				// Record the moment the tool actually starts so tool_status can
				// report real execution time (vs. time spent waiting on the model).
				conv.toolStartTimes.set(event.toolCallId, Date.now());
				// 插件扩展点：工具开始执行（异常由 emitToolEvent 隔离）。
				this.onToolEvent?.({ phase: "start", toolName: event.toolName, conversationId: conv.id });
				break;
			}
			case "tool_execution_end": {
				conv.runningToolNames.delete(event.toolCallId);
				const startedAt = conv.toolStartTimes.get(event.toolCallId);
				conv.toolStartTimes.delete(event.toolCallId);

				// SDK 1.1+ reports execute() time on a monotonic clock; wall clock is the fallback.
				const durationMs = event.durationMs ??
					(startedAt !== undefined ? Date.now() - startedAt : undefined);
				// 插件扩展点：工具结束执行（带耗时与错误标志）。
				this.onToolEvent?.({
					phase: "end",
					toolName: event.toolName,
					conversationId: conv.id,
					...(durationMs !== undefined ? { durationMs } : {}),
					isError: event.isError,
				});
				const exitCode = toolExitCode(event.result, event.isError);
				this.emit({
					type: "tool_status",
					conversationId: conv.id,
					running: false,
					parentToolCallId: event.parentToolCallId,
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					isError: event.isError,
					exitCode,
					durationMs,
				});
				break;
			}
			case "tool_execution_update": {
				const update = toolOutputUpdate(event.partialResult);
				// Same display-layer strip as serializeMessage so the running card
				// and the persisted card show identical text (escape codes removed).
				if (update) update.delta = stripAnsi(update.delta);
				const details = (event.partialResult as { details?: unknown })?.details;
				const codemode = event.toolName === "codemode" ? codemodeDetails(details) : undefined;
				if (codemode) (conv.codemodeHistory ??= new CodemodeHistory()).live.set(event.toolCallId, codemode);
				if (update || codemode) {
					this.emit({
						type: "tool_delta",
						parentToolCallId: event.parentToolCallId,
						conversationId: conv.id,
						seq: ++conv.deltaSeq,
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						delta: "",
						...update,
						codemode,
					});
				}
				break;
			}
			case "queue_update":
				this.executionTraces.forSession(conv.session.sessionId)?.observeQueue(event.steering, event.followUp);
				conv.knowledge.nativeSteering = event.steering.map(skillAwareTitleText);
				conv.knowledge.nativeFollowUp = event.followUp.map(skillAwareTitleText);
				this.refreshKnowledgeQueue(conv);
				this.scheduleKnowledgeDrain(conv);
				break;
			// A run finished or a new entry was persisted — keep the session list fresh
			// (new chat + first message, completed turns, compaction, etc.).
			case "agent_settled": {
				const last = conv.session.messages.at(-1);
				const pending = this.handoffRequests.get(conv);
				if (event.aborted || last?.role !== "assistant" || last.stopReason !== "stop") {
					if (!pending?.manual || event.aborted) this.handoffRequests.delete(conv);
				} else this.observeHandoffUsage(conv, true);
				if (this.handoffRequests.has(conv)) setImmediate(() => void this.tryHandoff(conv));
				void this.sources?.ready(conv.session.modelRuntime).then(() => this.listModels()).catch(() => {});
				if (this.pendingMcpReload.delete(conv.id)) void this.reloadMcpConversation(conv).catch(error => this.emit({ type: "notice", level: "error", text: `MCP reload failed: ${error.message}` }));

				conv.lastTaskEndedAt = Date.now();
				this.scheduleSessionsRefresh();
				// SDK 1.1+: a user stop between model calls leaves stopReason "stop"; never remind after it.
				// Host continuations are serialized outside this callback by runRecovery.

				// Deferred settings reload: settings (system prompt / skills /
				// extensions) changed while the run was streaming — applying now
				// would have torn down the in-flight run.
				if (this.settingsSvc.hasPendingReload() && !this.disposed) {
					this.settingsSvc.consumePendingReload();
					void this.applySettingsReload();
				}
				this.scheduleKnowledgeDrain(conv);
				break;
			}
			case "entry_appended":
				this.scheduleSessionsRefresh();
				break;
			case "message_end": {
				if (event.message.role === "assistant") {
					conv.thinkingTimings.finish(event.message.timestamp);
					this.thinkingDurationStore.save(conv.session.sessionFile, event.message.timestamp, conv.thinkingTimings.finishedDurations(event.message.timestamp));
				}
				break;
			}
			case "message_update": {
				conv.thinkingTimings.observe(event.message.timestamp, event.assistantMessageEvent);
				// Live assistant-message increment, deliberately OUTSIDE the snapshot
				// channel: send() drops snapshots under backpressure (big sessions),
				// but this small message must always get through or the UI freezes on
				// stale state. Only the ACTIVE conversation streams to the browser —
				// background conversations would clobber the streaming view; their
				// state arrives via snapshot when switched to.
				if (conv.id !== this.conv.id) break;
				const ame = event.assistantMessageEvent;
				const m = event.message as { timestamp?: number };
				const call = ame.type === "toolcall_end" ? ame.toolCall
					: ame.type === "toolcall_start" || ame.type === "toolcall_delta" ? ame.partial.content[ame.contentIndex] : undefined;
				const isChange = !!call && call.type === "toolCall" && (call.name === "write" || call.name === "edit");
				const now = Date.now();
				this.lastDeltaAt = now;
				// write / edit 预览是累计参数（不是增量）：中间 token 按间隔合并，
				// 跳过的不会让客户端缺内容，下一份预览自带最新全文。
				if (isChange && !changePreviewDue(conv.changePreviewAt, ame.type, now)) break;
				if (isChange) conv.changePreviewAt = now;
				const toolCall = (() => {
					if (!call || call.type !== "toolCall" || !call.id) return undefined;
					if (call.name === "bash" || call.name === "bash_task") return serializeCommandPreview(call, ame.type === "toolcall_end");
					if (call.name === "write" || call.name === "edit") return serializeChangePreview(call);
					return undefined;
				})();
				const thought = ame.type === "thinking_delta" ? ame.partial.content[ame.contentIndex] : undefined;
				this.emit({
					type: "message_delta",
					conversationId: conv.id,
					seq: ++conv.deltaSeq,
					// Must match serializeStreamingMessage()'s stable id so deltas
					// patch onto the snapshot's streamingMessage and reconcile.
					messageId: `stream-${m?.timestamp ?? 0}`,
					usage: (() => {
						try {
							const t = this.session.getSessionStats().tokens;
							return t ? { input: t.input, output: t.output, total: t.total } : null;
						} catch {
							return null;
						}
					})(),
					// Strip `partial` (the cumulative message): re-serializing it per
					// token is exactly what we're trying to avoid. The next snapshot
					// carries the authoritative full message anyway.
					assistantMessageEvent: {
						type: ame.type,
						contentIndex: "contentIndex" in ame ? ame.contentIndex : undefined,
						delta: "delta" in ame && !toolCall ? ame.delta : undefined,
						toolCall,
						commandCall: toolCall && (toolCall.name === "bash" || toolCall.name === "bash_task") ? toolCall : undefined,
						summaryDelta: (ame.type === "thinking_delta" && thought?.type === "thinking" && !thought.redacted && streamsThoughtSummaries(ame.partial.api)) || undefined,
					},
				});
				break;
			}
			default:
				break;
		}
		// Snapshot checkpoint policy: deltas carry live rendering during streaming;
		// full snapshots are reconciliation checkpoints taken immediately at
		// run/tool boundaries and on a slow timer otherwise.
		if (event.type === "agent_settled") {
			this.flushSnapshot();
		} else if (event.type === "tool_execution_end") {
			this.scheduleSnapshot(SNAPSHOT_INTERVAL_MS);
		} else if (event.type === "message_update" && (event.assistantMessageEvent.type === "text_delta" || event.assistantMessageEvent.type === "thinking_delta")) {
			// These deltas are directly applicable. Structural events and get_state reconcile.
			return;
		} else {
			this.scheduleSnapshot();
		}
	}

	/** Debounced push of the persisted session list + open conversations. */
	private scheduleSessionsRefresh(): void {
		if (this.sessionsTimer) return;
		this.sessionsTimer = setTimeout(() => {
			this.sessionsTimer = null;
			if (this.disposed) return;
			for (const conv of [...this.convs.values()]) {
				if (conv.wiki && conv.id !== this.activeId && !conv.session.isStreaming && !conv.runRecovery?.pending) this.removeConversation(conv.id);
			}
			this.invalidateLists();
			this.emitConversations();
			void this.pushSessions();
		}, 800);
		// pushSessions no-ops unless the client opted in via list_sessions.
	}

	/** toolResult.content array → revision stamp, so swapping the array object
	 *  invalidates the entry without hashing the (up to 1.6 MB) output text.
	 *  `nestedCalls`/`details` edits are caught by the metadata hash below;
	 *  in-place edits INSIDE the content blocks are not (content is append-only
	 *  per tests/unit/toolresult-immutability.test.ts). */
	private toolContentIds = new WeakMap<object, number>();
	private toolContentSeq = 0;
	private metadataHashSnapshotMs = 0;
	private collectingMetadataHash = false;
	private skillCacheKey(): string {
		const skills = this.conv.session.resourceLoader.getSkills().skills;
		return createHash("sha256").update(JSON.stringify(skills.map(s => [s.name, s.filePath]))).digest("hex");
	}

	/** Serialize a persisted message with a STABLE id + cached object reference.
	 *
	 *  `contentKey` lets currentMessages() pass the key it already computed for
	 *  this message: the identity is exactly the same string, but a big session
	 *  re-walks every message twice per snapshot otherwise. */
	private serializeCached(m: AgentMessage, entryId?: string, occurrence = 0, contentKey?: string, skillKey = this.skillCacheKey()): UiMessage | null {
		const conv = this.conv;
		const timings = this.timings;
		const t0 = timings.enabled ? performance.now() : -1;
		// toolResult messages are keyed by toolCallId; everything else by
		// role+timestamp. A single prompt can emit several same-role messages
		// within the SAME millisecond (multiple attachment asides), so the
		// timestamp alone collides in the cache and only the first one renders
		// — append a full-content fingerprint to keep them distinct while
		// staying stable across snapshots (content never changes once persisted).
		const tf = timings.enabled && contentKey === undefined ? performance.now() : -1;
		contentKey ??=
			m.role === "toolResult"
				? `t:${m.toolCallId}`
				: `${m.role}:${m.timestamp}:${contentFingerprint(m)}`;
		if (tf >= 0) timings.add("fingerprint", performance.now() - tf);
		const key = entryId ? `entry:${entryId}:${contentKey}` : occurrence ? `${contentKey}:occurrence:${occurrence}` : contentKey;
		let n = conv.msgIds.get(key);
		if (n === undefined) {
			n = conv.nextMsgId++;
			conv.msgIds.set(key, n);
		}
		// Persisted content is immutable; inspect mutable projected metadata without
		// rebuilding or hashing the potentially very large output on every snapshot.
		// The metadata hash is the contract for in-place edits of `details` /
		// `nestedCalls` (tests/recovery-service-test.mjs): dropping it made those
		// edits invisible, which the review rejected in favour of correctness.
		let toolRevision = "";
		if (m.role === "toolResult") {
			const tm = timings.enabled ? performance.now() : -1;
			let contentId = this.toolContentIds.get(m.content);
			if (contentId === undefined) { contentId = ++this.toolContentSeq; this.toolContentIds.set(m.content, contentId); }
			const metadata = serializeMessage({ ...m, content: [] }, n);
			// Sampling reuses the JSON produced for the hash: no second stringify.
			const json = JSON.stringify(metadata);
			const digest = createHash("sha256").update(json).digest("hex");
			toolRevision = `:${contentId}:${digest}`;
			if (tm >= 0) {
				const elapsed = performance.now() - tm;
				timings.add("metadata_hash", elapsed);
				if (this.collectingMetadataHash) this.metadataHashSnapshotMs += elapsed;
				if (timings.detailed) {
					timings.count("metadata_chars", json.length);
					timings.count("metadata_bytes", Buffer.byteLength(json, "utf8"));
				}
			}
		}
		const cacheKey = `${key}#${n}${toolRevision}#${skillKey}`;
		const tl = timings.enabled ? performance.now() : -1;
		const cached = conv.uiMessageCache.get(cacheKey);
		if (tl >= 0) {
			timings.add("cache_lookup", performance.now() - tl);
			timings.count(cached ? "cache_hit" : "cache_miss");
		}
		if (cached) { if (t0 >= 0) timings.add("serialize_cached", performance.now() - t0); return cached; }
		// User-message id suffix is a 1-based count of user messages sharing
		// this timestamp (that's what resolveUserMessageEntryId() expects). n is
		// a global per-conversation counter across ALL roles, so it can't be
		// reused as the seq — otherwise editing anything but the first question
		// fails to resolve ("找不到要编辑的消息").
		let seq = n;
		if (m.role === "user") {
			// Assigned once per message: re-serializing after cache eviction must
			// keep the same id, or edits resolve the wrong message.
			const known = conv.userSeqByKey.get(key);
			if (known !== undefined) seq = known;
			else {
				const ts = m.timestamp ?? 0;
				seq = (conv.userSeqByTs.get(ts) ?? 0) + 1;
				conv.userSeqByTs.set(ts, seq);
				conv.userSeqByKey.set(key, seq);
			}
		}
		const measured = conv.thinkingTimings.annotate(serializeMessage(m, seq, { cwd: conv.cwd, skills: conv.session.resourceLoader.getSkills().skills }), m.timestamp ?? 0);
		const msg = this.thinkingDurationStore.annotate(measured, conv.session.sessionFile, m.timestamp ?? 0);
		if (msg) {
			if (m.role === "toolResult") msg.toolOutputUrl = `/api/tool-output?${new URLSearchParams({ clientId: this.clientId, conversationId: conv.id, toolCallId: m.toolCallId })}`;
			conv.uiMessageCache.set(cacheKey, msg);
			// Bound the cache (marathon sessions otherwise grow without limit;
			// single messages can reach TEXT_CAP = 200K chars). Map iteration is
			// insertion order, so dropping from the front evicts the oldest —
			// recent messages (the ones every snapshot touches) always survive.
			// Safe: a miss just recomputes an identical object on next access.
			// Every snapshot walks the whole transcript, so the cap must cover it:
			// a cap below the message count evicts entries just before they are
			// needed again and every snapshot re-serializes everything.
			let excess = conv.uiMessageCache.size - (conv.session.agent.state.messages.length + UI_MESSAGE_CACHE_CAP);
			while (excess-- > 0) {
				const oldest = conv.uiMessageCache.keys().next().value;
				if (oldest === undefined) break;
				conv.uiMessageCache.delete(oldest);
			}
		}
		if (t0 >= 0) this.timings.add("serialize_cached", performance.now() - t0);
		return msg;
	}

	/** Current messages array (with the existing sig-reuse optimization).
	 *  Element objects are reference-stable (serializeCached cache), which is
	 *  what lets emitSnapshotNow detect append-only growth via identity walk. */
	private currentMessages(): UiMessage[] {
		const t0 = this.timings.enabled ? performance.now() : -1;
		this.metadataHashSnapshotMs = 0;
		this.collectingMetadataHash = t0 >= 0;
		const conv = this.conv;
		const tree = conv.tree?.refresh();
		const messageKey = (m: AgentMessage) => m.role === "toolResult" ? `t:${m.toolCallId}` : `${m.role}:${m.timestamp}:${contentFingerprint(m)}`;
		if (tree && conv.treeProjectionRevision !== tree.revision) {
			conv.treeEntryIds = new Map();
			for (const entry of conv.session.sessionManager.buildSessionProjection().entries) for (const m of entry.messages) {
				const key = messageKey(m), ids = conv.treeEntryIds.get(key) ?? [];
				ids.push(entry.sourceEntry.id); conv.treeEntryIds.set(key, ids);
			}
			conv.treeProjectionRevision = tree.revision;
		}
		const occurrences = new Map<string, number>();
		const skillKey = this.skillCacheKey();
		const projectedMessages = projectToolTextMessages(conv.session.agent.state.messages
			.map((m) => {
				const key = messageKey(m), index = occurrences.get(key) ?? 0; occurrences.set(key, index + 1);
				const entryId = conv.treeEntryIds?.get(key)?.[index];
				const value = this.serializeCached(m, entryId, index, key, skillKey);
				// decorate() JSON-stringifies the tree metadata and re-reads the
				// upstream entry on every call; with no metadata for an entry it
				// could only return `{...message, entryId}`, which nothing reads.
				const tree = conv.tree;
				if (!value || !entryId || !tree) return value ?? null;
				if (!value.summaryFiles && !tree.hasDecoration(entryId)) return value;
				return tree.decorate(value, entryId);
			})
			.filter((m): m is NonNullable<typeof m> => m !== null));
		const liveMessages = withSessionErrors(conv.session.sessionManager, projectedMessages, (message, entryId) => this.serializeCached(message, entryId));
		const archive = this.archiveFor(conv);
		const rawMessages = archive.length ? [...archive, ...liveMessages] : liveMessages;
		// Reuse the previous array when nothing changed: the element objects are
		// cached (reference-stable) anyway, and a stable array reference lets the
		// frontend memoize derived maps instead of rebuilding them every 60ms.
		const messages =
			conv.lastMessagesArray.length === rawMessages.length && rawMessages.every((m, i) => m === conv.lastMessagesArray[i]) ? conv.lastMessagesArray : rawMessages;
		conv.lastMessagesArray = messages;
		if (t0 >= 0) {
			this.collectingMetadataHash = false;
			this.timings.add("metadata_hash_snapshot", this.metadataHashSnapshotMs);
			this.timings.add("current_messages", performance.now() - t0);
		}
		return messages;
	}

	/** Build every UiState field EXCEPT messages (the expensive part). */
	private buildLightState(
		rev: number,
		messages: UiMessage[],
	): Omit<UiState, "messages" | "rev"> & { rev: number } {
		const t0 = this.timings.enabled ? performance.now() : -1;
		const conv = this.conv;
		const state = conv.session.agent.state;
		const model = state.model;
		const streamingMessage = state.streamingMessage
			? conv.thinkingTimings.annotate(serializeStreamingMessage(state.streamingMessage, { cwd: conv.cwd, skills: conv.session.resourceLoader.getSkills().skills }), state.streamingMessage.timestamp ?? 0)
			: null;
		let stats: UiState["stats"] = {
			totalMessages: 0,
			tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			cost: 0,
			contextUsage: { tokens: null, contextWindow: 0, percent: null },
			contextParts: null,
		};
		try {
			const ts = this.timings.enabled ? performance.now() : -1;
			const session = conv.session;
			const cached = this.snapshotStats.get(session);
			const revision = conv.treeProjectionRevision;
			if (cached && cached.messages === state.messages && cached.length === state.messages.length && cached.model === model && cached.prompt === session.systemPrompt && cached.revision === revision) {
				stats = { ...cached.stats, cacheWarming: cacheWarmingView(session) };
			} else {
				const s = session.getSessionStats();
				stats = {
					totalMessages: s.totalMessages,
					tokens: s.tokens,
					cost: s.cost,
					cacheWarming: cacheWarmingView(this.session),
					contextUsage: s.contextUsage
						? {
								tokens: s.contextUsage.tokens,
								contextWindow: s.contextUsage.contextWindow,
								percent: s.contextUsage.percent,
							}
						: stats.contextUsage,
					contextParts: estimateContextParts(this.session.messages, this.session.systemPrompt, s.contextUsage?.tokens ?? null),
				};
				this.snapshotStats.set(session, { messages: state.messages, length: state.messages.length, model, prompt: session.systemPrompt, revision, stats });
			}
			if (ts >= 0) {
				// Named as the remainder of light_state minus the two children the
				// report subtracts; a separate per-block name would silently fall
				// off the SnapshotTimings name cap.
				this.timings.add("light_rest", performance.now() - ts);
			}
		} catch {
			// stats are best-effort
		}
		const progress = conv.wiki ? undefined : todoProjection(conv.session.sessionManager);
		const result = {
			engineeringTodo: progress?.current ?? null,
			engineeringRequestId: progress?.request ?? null,
			backgroundCommands: commandViews(this.session.sessionManager),
			tree: conv.tree?.refresh(),
			clientId: this.clientId,
			cwd: this.cwd,
			/** Canonical terminal workspace of the active conversation. Terminals are
			 *  workspace resources, so this — not conversationId — is what every
			 *  terminal message is routed by. Resolved through the same path as
			 *  pushTerminals() so the two can never disagree. */
			workspaceId: this.activeWorkspaceKey(),
			sessionId: this.session.sessionId,
			sessionFile: this.session.sessionFile,
			conversationId: this.activeId,
			cwdEvents: this.session.sessionManager.getBranch()
				.filter((entry) => entry.type === "custom" && entry.customType === "pi-harness:cwd-switch" && typeof (entry.data as { cwd?: unknown } | undefined)?.cwd === "string")
				.slice(-40)
				.map((entry) => ({ cwd: (entry as { data: { cwd: string } }).data.cwd, timestamp: Date.parse(entry.timestamp) })),
			rev,
			// The in-progress assistant message lives in state.streamingMessage
			// (the SDK only pushes it into state.messages at message_end). Surfacing
			// it here is what makes thinking + text stream into the browser at
			// ~60ms granularity instead of appearing only when the turn finishes.
			streamingMessage,
			codemode: (() => {
				const tc = this.timings.enabled ? performance.now() : -1;
				const value = (conv.codemodeHistory ??= new CodemodeHistory()).snapshot(conv.session.sessionManager, (message, entryId) => this.serializeCached(message, entryId));
				if (tc >= 0) this.timings.add("light_rest", performance.now() - tc);
				return value;
			})(),
			taskProgress: (() => {
				const tp = this.timings.enabled ? performance.now() : -1;
				const value = deriveTaskProgress(conv.id, messages, streamingMessage, conv.session.isStreaming || !!conv.runRecovery?.pending, conv.lastTaskEndedAt);
				if (tp >= 0) this.timings.add("light_rest", performance.now() - tp);
				return value;
			})(),
			isStreaming: this.session.isStreaming,
			wiki: !!conv.wiki,
			recovery: recoverySnapshot(conv.recovery),
			handoffHistory: this.archiveState(conv),
			runSettings: { ...(!conv.wiki && { handoff: this.handoffs.settings }), autoCompaction: conv.session.autoCompactionEnabled, autoRetry: conv.session.autoRetryEnabled, cacheWarming: conv.session.settingsManager.getCacheWarmingMode(), repetitionProtection: conv.runRecovery?.protection ?? true },
			runRecovery: conv.runRecovery?.status ?? null,
			model: model
				? {
						id: model.id,
						name: model.name,
						provider: model.provider,
						vision: model.input?.includes("image") ?? false,
				  }
				: null,
			...(this.session.routedModel ? { routedModel: {
				id: this.session.routedModel.model.id, name: this.session.routedModel.model.name,
				provider: this.session.routedModel.model.provider,
				vision: this.session.routedModel.model.input.includes("image"),
				thinkingLevel: this.session.routedModel.thinkingLevel,
			} } : {}),
			thinkingLevel: state.thinkingLevel,
			thinkingStatus: thinkingStatus(this.session),
			// Only the levels the current model actually supports — the SDK clamps
			// anything else, so the UI must not offer (or must disable) the rest.
			availableThinkingLevels: this.session.getAvailableThinkingLevels(),
			queue: { steering: conv.queueSteering, followUp: conv.queueFollowUp },
			errorMessage: state.errorMessage,
			tools: state.tools.map((t) => t.name),
			version: ++this.version,
			piConfigured: this.isPiConfigured(),
			piAgentInstalled: isPiCliInstalled(),
			stats,
		};
		if (t0 >= 0) {
			this.timings.add("light_state", performance.now() - t0);
			return result;
		}
		return result;
	}

	/** Emit one snapshot update — incremental when possible, full otherwise.
	 *
	 *  Persisted messages are content-immutable with reference-stable objects
	 *  (serializeCached), so an IDENTITY WALK over the previous array detects
	 *  append-only growth in O(n) pointer compares. Appends travel as
	 *  snapshot_delta carrying only the new tail + light fields; any mid-array
	 *  change/truncation (switch session, edit fork, compaction) or a forced
	 *  resync falls back to a full snapshot. The 10MB-stringify-per-checkpoint
	 *  cost of big sessions collapses to a few hundred bytes for the common
	 *  "nothing but stats/version changed" checkpoint. */
	private emitSnapshotNow(forceFull = false): void {
		if (this.disposed) return;
		const tsnap = this.timings.enabled ? performance.now() : -1;
		const finishTrace = this.executionTraces.beginHost(this.session.sessionId, "snapshot_build");
		const cur = this.currentMessages();
		const prev = this.emittedMessages;
		let incremental =
			!forceFull &&
			prev !== null &&
			this.emittedConvId === this.activeId &&
			prev.length <= cur.length;
		if (incremental && prev) {
			for (let i = 0; i < prev.length; i++) {
				if (prev[i] !== cur[i]) {
					incremental = false;
					break;
				}
			}
		}
		const rev = ++this.snapRev;
		const light = this.buildLightState(rev, cur);
		const sameTodo = light.engineeringTodo === this.emittedTodo;
		this.emittedTodo = light.engineeringTodo;
		let msg: ServerMessage;
		if (incremental && prev) {
			const { engineeringTodo, ...otherFields } = light;
			const baseRev = this.emittedRev;
			this.emittedMessages = cur;
			this.emittedConvId = this.activeId;
			this.emittedRev = rev;
			msg = {
				type: "snapshot_delta",
				conversationId: this.activeId,
				rev,
				baseRev,
				appended: cur.slice(prev.length),
				state: sameTodo ? otherFields : { ...otherFields, engineeringTodo },
			};
		} else {
			this.emittedMessages = cur;
			this.emittedConvId = this.activeId;
			this.emittedRev = rev;
			msg = {
				type: "snapshot",
				state: { ...light, messages: cur },
			};
		}
		if (tsnap >= 0) {
			const elapsed = performance.now() - tsnap;
			const kind = msg.type;
			// Build-only inclusive span: currentMessages, append detection,
			// buildLightState and message assembly. WS work is measured separately.
			this.timings.add("snapshot_total", elapsed);
			this.timings.add(`snapshot_total:${kind}`, elapsed);
			this.timings.count(`snapshot_generated:${kind}`);
		}
		finishTrace();
		this.emit(msg);
	}

	/** Resolve a browser-bridged dialog (select/confirm/input) for this session. */
	cancelRecovery(conversationId: string, operationId: string): void {
		const conv = this.convs.get(conversationId);
		if (!conv || conversationId !== this.activeId) return;
		const { compaction, retry, summary, branch } = conv.recovery;
		if (branch?.id === operationId) conv.session.abortBranchSummary();
		else if (summary?.id === operationId) { if (summary.source === "branchSummary") conv.session.abortBranchSummary(); else conv.session.abortCompaction(); }
		else if (compaction?.id === operationId) conv.session.abortCompaction();
		else if (retry?.id === operationId) conv.session.abortRetry();
	}

	traceRequest(message: Extract<ClientMessage, { type: "trace_get" }>): void {
		const conv = this.convs.get(message.conversationId);
		if (!conv) {
			this.emit({ type: "trace_result", reqId: message.reqId, conversationId: message.conversationId, open: message.open, export: message.export, error: "对话不可用" });
			return;
		}
		try {
			const file = conv.session.sessionFile;
			const chain = file && !conv.wiki ? this.handoffs.ancestors(file) : [];
			let sessionId = conv.session.sessionId;
			let archiveMessages: UiMessage[] | undefined;
			if (message.archiveId !== undefined) {
				const segment = chain.find(link => link.tx === message.archiveId);
				const source = segment && statSync(segment.source, { throwIfNoEntry: false });
				if (!segment || !source?.isFile() || !source.size) throw Error("交接历史不可用 / Archive unavailable");
				const manager = SessionManager.open(segment.source);
				if (!manager.getEntry(segment.leaf)) throw Error("交接分支不可用 / Archived branch unavailable");
				manager.branch(segment.leaf);
				sessionId = manager.getSessionId();
				archiveMessages = manager.buildSessionProjection().entries.flatMap(entry => entry.messages)
					.map((item, index) => serializeMessage(item, index + 1)).filter((item): item is UiMessage => item !== null);
			}
			const trace = this.executionTraces.reportSession(sessionId) as unknown as UiTraceSnapshot;
			this.emit({ type: "trace_result", reqId: message.reqId, conversationId: conv.id, open: message.open, export: message.export,
				activeSessionId: conv.session.sessionId, archiveIds: chain.map(link => link.tx), archiveMessages, trace });
		} catch (error) {
			this.emit({ type: "trace_result", reqId: message.reqId, conversationId: conv.id, open: message.open, export: message.export, error: error instanceof Error ? error.message : String(error) });
		}
	}

	async treeRequest(message: TreeRequest): Promise<void> {
		if (this.openingHistory) { this.emit({ type: "tree_navigate_result", conversationId: message.conversationId, reqId: message.reqId, status: "busy" }); return; }
		const conv = this.convs.get(message.conversationId);
		if (!conv?.tree || conv.id !== this.activeId) {
			this.emit({ type: "tree_navigate_result", conversationId: message.conversationId, reqId: message.reqId, status: "error", error: "只能操作当前活动对话。" }); return;
		}
		if (["tree_navigate", "session_fork", "session_reopen"].includes(message.type)) conv.runRecovery?.cancel();
		await conv.tree.request(message);
		this.flushSnapshot(true);
	}
	setRunSettings(message: Extract<ClientMessage, { type: "set_run_settings" }>): void {
		const conv = this.convs.get(message.conversationId);
		if (!conv || conv.id !== this.activeId) return;
		setConversationRunSettings(conv.session.settingsManager, message);
		if (typeof message.repetitionProtection === "boolean") conv.runRecovery?.setProtection(message.repetitionProtection);
		this.flushSnapshot();
	}
	async setCacheWarming(mode: Extract<ClientMessage, { type: "set_cache_warming" }>["mode"]): Promise<void> {
		try { await setGlobalCacheWarming(this.agentDir, mode); this.flushSnapshot(); }
		catch (error) { this.emitNotice("error", (error as Error).message); }
	}
	refreshCacheWarming(conversationId: string): void {
		if (conversationId === this.activeId) this.flushSnapshot();
	}

	private readonly recalledQueues = new Map<string, Extract<ServerMessage, { type: "queue_recalled" }>>();
	private readonly recalledHandoffs = new Map<string, () => void>();
	recoverHandoffInput(msg: Extract<ClientMessage, { type: "recover_handoff_input" }>) {
		const conv = this.conv, file = conv.session.sessionFile;
		if (!file || this.drainingHandoffs.has(conv) || conv.id !== msg.conversationId || conv.session.sessionId !== msg.sessionId) return;
		const input = this.handoffs.pending(this.clientId, file)[0];
		if (input?.status !== "delivering" || msg.requestId !== input.requestId) return;
		const requestId = "handoff-restore-" + input.requestId;
		if (msg.action === "retry") {
			if (this.recalledHandoffs.has(requestId)) return;
			this.handoffs.retry(input);
			void this.drainHandoff(conv);
			return;
		}
		if (msg.action !== "withdraw") return;
		const text = [input.text, ...(input.frozenExcerpts ?? []).filter(value => value != null)].join("\n\n");
		const attachments = input.attachments?.filter((_, index) => input.frozenExcerpts?.[index] == null);
		const result = { type: "queue_recalled" as const, conversationId: conv.id, requestId, text, images: [], attachments };
		this.recalledQueues.set(requestId, result);
		this.recalledHandoffs.set(requestId, () => {
			this.handoffs.finish(input);
			setImmediate(() => void this.drainHandoff(conv));
		});
		this.emit(result);
	}
	acknowledgeQueueRecall(conversationId: string, requestId: string): void {
		if (this.recalledQueues.get(requestId)?.conversationId !== conversationId) return;
		this.recalledQueues.delete(requestId);
		const finish = this.recalledHandoffs.get(requestId);
		if (finish) { finish(); this.recalledHandoffs.delete(requestId); this.flushSnapshot(); }
	}
	recallQueue(conversationId: string, requestId: string): void {
		const conv = this.convs.get(conversationId);
		if (!conv || conversationId !== this.activeId) return;
		const previous = this.recalledQueues.get(requestId);
		if (previous) { this.emit(previous); return; }
		if (this.recalledQueues.size >= 8) { this.emitNotice("warning", "请先接收已撤回的消息，再继续撤回。"); return; }
		const pending = conv.knowledge.pending.splice(0);
		const restored = recallPending(conv.session);
		this.executionTraces.forSession(conv.session.sessionId)?.cancelPendingPrompts("queue_recalled", [...restored.steering, ...restored.followUp], pending.flatMap(item => item.requestId ? [item.requestId] : []));
		conv.knowledge.nativeSteering = [];
		conv.knowledge.nativeFollowUp = [];
		this.refreshKnowledgeQueue(conv);
		const attachments = pending.flatMap(item => item.attachments ?? []);
		const result: Extract<ServerMessage, { type: "queue_recalled" }> = {
			type: "queue_recalled", conversationId, requestId,
			text: [...restored.steering, ...restored.followUp, ...pending.map(item => item.text)].join("\n\n"), images: restored.images,
			...(attachments.length ? { attachments } : {}),
		};
		this.recalledQueues.set(requestId, result);
		this.emit(result);
		this.flushSnapshot();
	}

	private toolResultForDownload(conversationId: string, toolCallId: string) {
		const conv = this.convs.get(conversationId);
		if (!conv) throw Object.assign(new Error("Output access denied"), { code: "EACCES" });
		// Context projection omits pre-compaction records. Native entries retain them.
		const result = conv.session.sessionManager.getEntries().flatMap(entry => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolCallId === toolCallId ? [entry.message] : []).at(-1)
			?? conv.session.messages.find(m => m.role === "toolResult" && m.toolCallId === toolCallId);
		if (!result || result.role !== "toolResult") throw Object.assign(new Error("Output access denied"), { code: "EACCES" });
		return { conv, result };
	}
	searchToolSchema(conversationId: string, toolCallId: string, name: string) {
		const { conv, result } = this.toolResultForDownload(conversationId, toolCallId);
		const loaded = (result.details as { loaded?: unknown } | undefined)?.loaded;
		if (result.toolName !== "tool_search" || result.isError || !Array.isArray(loaded) || !loaded.includes(name)) return undefined;
		return conv.session.getAllTools().find(tool => tool.name === name)?.parameters;
	}
	async listToolOutputs(conversationId: string, toolCallId: string) {
		const { conv, result } = this.toolResultForDownload(conversationId, toolCallId);
		const task = commandViews(conv.session.sessionManager).find(task => task.id === toolCallId);
		const path = task?.fullOutputPath ?? nativeToolDetails(result.toolName, result)?.fullOutputPath;
		const text = result.content.filter(part => part.type === "text").map(part => part.text).join("\n");
		return toolOutputManifest(conv.cwd, result.toolName, text, typeof path === "string" ? path : undefined);
	}
	async downloadToolOutput(conversationId: string, toolCallId: string, outputId?: string) {
		const { conv, result } = this.toolResultForDownload(conversationId, toolCallId);
		const task = commandViews(conv.session.sessionManager).find(task => task.id === toolCallId);
		const path = task?.fullOutputPath ?? nativeToolDetails(result.toolName, result)?.fullOutputPath;
		if (outputId && !(typeof path === "string" && outputId === toolOutputId(path))) {
			const output = (await this.listToolOutputs(conversationId, toolCallId)).find(output => output.id === outputId);
			if (!output) throw Object.assign(new Error("Output access denied"), { code: "EACCES" });
			return { name: output.name, handle: await openToolOutput(conv.cwd, output.path) };
		}
		if (typeof path === "string") return { name: path.split(/[\\/]/).pop()!, handle: await openToolOutput(conv.cwd, path) };
		return { name: "tool-output.txt", handle: { createReadStream: () => Readable.from(task ? [task.output] : result.content.filter(part => part.type === "text").map(part => part.text + "\n")) } };
	}

	resolveDialog(conversationId: string, id: string, value: string | boolean | null): void {
		if (conversationId !== this.activeId) return;
		this.convs.get(conversationId)?.webUi.resolveDialog(id, value);
	}

	/** Setup is ready only when the effective catalog has a selectable authenticated model. */
	isPiConfigured(): boolean {
		return this.runtime.services.modelRuntime.getAvailableSnapshot().some(m => this.sources?.visible(m.provider) ?? isSelectableProvider(m.provider));
	}

	/** Set by index.ts: called when /pi-harness:quit is invoked. */
	onQuit: (() => boolean) | undefined = undefined;
	/** 本客户端成功切换工作区（set_cwd）后触发，参数为新绝对路径。
	 *  attach 时由 AgentService 接到全局 onClientCwdChanged —— 编辑器等
	 *  工作区跟随型插件借此把根目录切到用户当前项目。 */
	onCwdChanged: ((abs: string) => void) | undefined = undefined;

	/** Ask the npm registry for the latest pi-harness version and report it. */
	async checkUpdate(): Promise<void> {
		return checkUpdate((msg) => this.emit(msg));
	}

	async checkComponentUpdates(requestId: string): Promise<void> {
		const session = this.session;
		const cwd = this.cwd;
		this.emit({ type: "component_updates", requestId, cwd, phase: "checking", items: [] });
		try {
			const manager = packageManagerFor(session, cwd, this.agentDir);
			const items = await checkComponents(updateTargets(session, manager));
			this.emit({ type: "component_updates", requestId, cwd, phase: "ready", items, restartRequired: componentRestartRequired() });
		} catch (error) {
			this.emit({ type: "component_updates", requestId, cwd, phase: "error", items: [], error: String(error) });
		}
	}

	async updateComponent(requestId: string, id: string): Promise<void> {
		const cwd = this.cwd;
		const session = this.session;
		this.emit({ type: "component_updates", requestId, cwd, phase: "updating", items: [] });
		try {
			const manager = packageManagerFor(session, cwd, this.agentDir);
			const targets = updateTargets(session, manager);
			await updateComponentPackage(targets, id, (source) => manager.update(source));
			// SDK modules may be shared by other conversations. Restart, rather than
			// hot-swapping one session and claiming every session now runs new code.
			const items = await checkComponents(updateTargets(session, manager));
			this.emit({ type: "component_updates", requestId, cwd, phase: "updated", items, restartRequired: true });
		} catch (error) {
			this.emit({ type: "component_updates", requestId, cwd, phase: "error", items: [], error: error instanceof Error ? error.message : String(error) });
		}
	}

	async installPiAgent(): Promise<void> {
		await installPiAgent(this.agentDir, (msg) => this.emit(msg));
		this.flushSnapshot();
	}

	/** Send a snapshot immediately (cancels any pending throttled one).
	 *  forceFull skips the incremental path — used by get_state so a (re)
	 *  connecting or desynced client always receives an authoritative full
	 *  state it can rebuild from. */
	flushSnapshot(forceFull = false): void {
		if (this.snapshotTimer) {
			clearTimeout(this.snapshotTimer);
			this.snapshotTimer = null;
		}
		this.emitSnapshotNow(forceFull);
	}

	private scheduleSnapshot(delay?: number): void {
		for (const conv of this.convs.values()) if (this.handoffRequests.has(conv) && !this.handoffControllers.has(conv)) setImmediate(() => void this.tryHandoff(conv));
		if (this.disposed) return;
		// During active streaming the deltas carry live rendering — full snapshots
		// are just a periodic reconciliation checkpoint, so send them far less
		// often (they serialize the whole session; big sessions made this path OOM).
		const interval = delay ?? (Date.now() - this.lastDeltaAt < DELTA_ACTIVE_WINDOW_MS
				? STREAMING_SNAPSHOT_INTERVAL_MS
				: SNAPSHOT_INTERVAL_MS);
		const due = Date.now() + interval;
		if (this.snapshotTimer) {
			if (due >= this.snapshotDueAt) return;
			clearTimeout(this.snapshotTimer);
		}
		this.snapshotDueAt = due;
		this.snapshotTimer = setTimeout(() => {
			this.snapshotTimer = null;
			this.emitSnapshotNow();
		}, interval);
	}

	async exportTraceChain(message: Extract<ClientMessage, { type: "trace_chain_export" }>) {
		if (this.convs.get(message.conversationId)?.session.sessionId !== message.sessionId) {
			this.emit({ type: "notice", conversationId: message.conversationId, level: "error", text: "Trace 会话已切换，请刷新后重试。 / Trace session changed; refresh and retry." });
			return;
		}
		await this.exportSession(message, message.format === "html" ? "trace-chain-html" : "trace-chain");
	}

	private async exportSession(context: { conversationId: string }, format: SessionExportFormat, original = false): Promise<void> {
		const conv = this.convs.get(context.conversationId);
		if (this.disposed || !conv || this.activeId !== conv.id) {
			this.emit({ type: "notice", conversationId: context.conversationId, level: "error", text: "导出对话不可用" });
			return;
		}
		const session = conv.session;
		const sessionId = session.sessionId;
		try {
			const download = await this.sessionExports.create(this.clientId, conv.id, session, format, () =>
				!this.disposed && this.activeId === conv.id && this.convs.get(conv.id) === conv && conv.session === session && session.sessionId === sessionId,
				original ? summary => conv.webUi.confirm("导出原文 / Export original", `原文可能包含凭据。仅确认本次内容，60 秒后失效。 / Original may contain credentials. This confirmation expires in 60 seconds.\n${JSON.stringify(summary.counts)}`, { timeout: 60_000 }) : undefined,
				id => this.executionTraces.reportSession(id));
			this.emit({ type: "session_export", conversationId: conv.id, sessionId, token: download.token, name: download.name, format });
			this.emit({
				type: "notice", conversationId: conv.id, level: "info",
				text: `${original ? "原文导出 / Original export" : "脱敏导出 / Redacted export"} · ${JSON.stringify(download.redaction.counts)} · ${download.redaction.replacements} 处 / occurrences. ${format === "conversation" || format === "trace-chain" || format === "trace-chain-html" ? "包含所有会话段 / Includes all sessions." : format === "html" ? "包含完整会话树 / Includes the full session tree." : "仅当前分支 / Current branch only."}`,
			});
		} catch (error) {
			this.emit({ type: "notice", conversationId: conv.id, level: "error", text: `导出会话失败：${(error as Error).message}` });
		}
	}

	consumeSessionExport(conversationId: string, sessionId: string, token: string) {
		return this.sessionExports.consume(this.clientId, conversationId, sessionId, token, () => {
			const conv = this.convs.get(conversationId);
			return !this.disposed && conv?.session.sessionId === sessionId;
		});
	}

	finishSessionExport(token: string): Promise<void> {
		return this.sessionExports.finish(token);
	}

	/** Slash-command catalog + native command execution — 自包含模块，见
	 *  slash-commands.ts（内置命令拦截 + 扩展/模板/技能目录推送）。 */
	private readonly slash = new SlashCommandsService({
		knowledgeEnabled: () => !this.conv.wiki,
		isModelVisible: provider => this.sources?.visible(provider) ?? isSelectableProvider(provider),
		emit: (msg) => this.emit(msg),
		cwd: () => this.cwd,
		getSession: () => this.session,
		startNewSession: () => this.startNewSession(),
		restartSession: (conversationId) => this.restartSession(conversationId),
		traceCommand: (context, format) => this.traceRequest({ type: "trace_get", reqId: `command-${context.requestId}`, conversationId: context.conversationId, open: true, ...(format ? { export: format } : {}) }),
		exportCommand: (context, format, original) => this.exportSession(context, format, original),
		treeCommand: async (name, args, context) => {
				const conv = this.conv;
				if (conv.id !== context.conversationId) return;
				if (name === "tree" || name === "fork") this.emit({ type: "tree_open", conversationId: conv.id, mode: name === "fork" ? "fork" : "tree" });
				else if (name === "name") {
					conv.tree?.assertWritable();
					if (!args.trim()) { this.emitNotice("info", "用法：/name <名称>"); return; }
					conv.session.setSessionName(args.trim().slice(0, 200)); conv.title = args.trim().slice(0, 200);
					this.invalidateLists(); this.scheduleSessionsRefresh(); this.flushSnapshot();
				} else await this.treeRequest({ type: "session_clone", conversationId: conv.id, reqId: `command-${context.requestId}` });
			},
			setModel: (id) => this.setModel(id),
		setCwd: (path) => this.setCwd(path),
		refreshSessions: () => this.refreshSessions(),

		onQuit: () => this.onQuit?.() ?? false,
	});

	/** Catalog push — index.ts get_commands / attach / cwd 切换等都会调用。 */
	pushSlashCommands(): Promise<void> {
		return this.slash.push();
	}

	/** 模型/服务商配置管理 —— 自包含模块，见 model-admin.ts。 */
	private readonly modelAdmin!: ModelAdminService;

	/** Persist an api-key credential for a provider (auth.json). */
	setProviderApiKey(provider: string, apiKey: string): Promise<void> {
		return this.modelAdmin.setProviderApiKey(provider, apiKey);
	}
	clearProviderApiKey(provider: string): Promise<void> {
		return this.modelAdmin.clearProviderApiKey(provider);
	}
	listProviders(): Promise<void> {
		return this.modelAdmin.listProviders();
	}
	listModelsConfig(): Promise<void> {
		return this.modelAdmin.listModelsConfig();
	}
	fetchModelsList(
		reqId: number,
		baseUrl: string,
		apiKey?: string,
		authHeader?: boolean,
		api?: string,
	): Promise<void> {
		return this.modelAdmin.fetchModelsList(reqId, baseUrl, apiKey, authHeader, api);
	}
	refreshProviderModels(providerId: string, reqId: number): Promise<void> {
		return this.modelAdmin.refreshProviderModels(providerId, reqId);
	}
	/** Copy a built-in provider into an editable custom-provider draft
	 *  (clone_provider_result) — lets the user run a second API key without
	 *  overwriting the built-in one. */
	cloneProvider(providerId: string, reqId: number): Promise<void> {
		return this.modelAdmin.cloneProvider(providerId, reqId);
	}
	saveModelConfig(providerId: string, config: unknown): Promise<void> {
		return this.modelAdmin.saveModelConfig(providerId, config as never);
	}
	deleteModelConfig(providerId: string): Promise<void> {
		return this.modelAdmin.deleteModelConfig(providerId);
	}

	// ---------------------------------------------------------------------------
	// Settings (system prompt / skills / extensions / presets)
	// ---------------------------------------------------------------------------

	/** Push the full settings state (current settings + loaded skills/extensions
	 *  with enabled flags + saved presets). Pushed on attach and after every
	 *  settings change. */
	pushSettings(): void {
		this.settingsSvc.push();
	}

	/** Extensions/skills changed externally (e.g. `pi remove` finished in the
	 *  terminal): re-run session.reload() and re-push state. Streaming-safe —
	 *  deferred to agent_settled, same as settings reloads. */
	async reloadExtensions(): Promise<void> {
		// Extension code changed on disk: refresh the module cache (issue #64).
		bumpExtensionModuleCache();
		return this.settingsSvc.applyRuntime();
	}

	/** Persist + apply a partial settings update (prompt text/mode, toggles). */
	async setSettings(partial: Partial<import("./client-state.js").ClientSettings>): Promise<void> { await this.settingsSvc.set(partial); }

	/** Replace the current settings with the named preset and apply it. */

	/** Remove a named preset. */

	/** 把终端工具开关应用到 session 的活跃工具集：关闭时从活跃集中剔除
	 *  terminal_*（工具仍留在注册表，重开时可直接加回）。session.reload() 与新
	 *  会话创建都会把 custom 工具加回活跃集，所以这两条路径之后都要重放本方法。 */

	/** 把插件 AI 工具同步进一个已存在的会话（新增/更新/移除）。
	 *  实际 diff 逻辑在 plugins.ts 的 syncPluginToolsIntoSession（可单测）。 */

	/** index.ts 经 pluginMgr.onAgentToolsChanged 触发：把插件 AI 工具推入全部会话。 */

	private async applySettingsReload(): Promise<void> {
		// 兼容旧入口：reload + 刷目录在宿主回调里完成
		return this.settingsSvc.applyRuntime();
	}

	// ---------------------------------------------------------------------------
	// Commands
	// ---------------------------------------------------------------------------

	/** True when the service is draining (quiesced): emits a rejection notice
	 *  and returns true. Guards every NEW-work entry point (prompt / new chat /
	 *  edit-resend / session resume / goal wizard) — existing runs keep going.
	 *  Called BEFORE any LLM/token work starts so quiesce is a hard admission
	 *  gate, not a best-effort hint. */
	private quiesceBlocked(): boolean {

		if (!this.isQuiesced()) return false;
		this.emit({
			type: "notice",
			level: "error",
			text: "服务器正在排空存量工作（quiesce），已拒绝新的对话/消息/编辑。存量运行会继续跑完；用 pi-harness server unquiesce 可恢复。",
		});
		this.flushSnapshot();
		return true;
	}

	/** Conversations with an in-flight run — active work for quiesce status. */
	activeConversations(): number {
		let n = 0;
		for (const c of this.convs.values()) {
			try {
				if (c.session.isStreaming || hasRunningCommand(c.session.sessionManager)) n += 1;
			} catch {
				// session being replaced — not running
			}
		}
		return n;
	}

	/** Messages queued in the SDK (steer + follow-up) — pending work for
	 *  quiesce status. Quiesce refuses to add more, so this only drains. */
	pendingMessages(): number {
		let n = 0;
		for (const c of this.convs.values())
			n += c.queueFollowUp.length + c.queueSteering.length;
		return n;
	}

	private refreshKnowledgeQueue(conv: Conversation): void {
		const preview = (text: string) => {
			const value = skillAwareTitleText(text);
			return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
		};
		conv.queueSteering = [...conv.knowledge.nativeSteering, ...conv.knowledge.pending.filter(item => !item.queue).map(item => preview(item.normalizedText))];
		conv.queueFollowUp = [...conv.knowledge.nativeFollowUp, ...conv.knowledge.pending.filter(item => item.queue).map(item => preview(item.normalizedText))];
	}

	private readonly submitting = new Map<Conversation, number>();
	private readonly preparingKnowledge = new Map<Conversation, AbortController>();

	private scheduleKnowledgeDrain(conv: Conversation): void {
		if (this.disposed) return;
		setImmediate(() => {
			if (this.disposed || this.convs.get(conv.id) !== conv) return;
			const state = conv.knowledge;
			if (state.draining || this.submitting.has(conv)) return;
			if (conv.session.isStreaming || conv.runRecovery?.pending || state.nativeSteering.length || state.nativeFollowUp.length || conv.tree?.busy) {
				if ((state.active || state.pending.length) && conv.runRecovery?.pending && !conv.session.isStreaming) setTimeout(() => this.scheduleKnowledgeDrain(conv), 100);
				return;
			}
			state.active = undefined;
			if (this.activeId !== conv.id) return;
			const next = state.pending.shift();
			this.refreshKnowledgeQueue(conv);
			if (!next) { this.flushSnapshot(); return; }
			state.draining = true;
			void this.deliverAcceptedPrompt(next.text, next.attachments, next.queue, next.requestId, undefined, undefined, next)
				.finally(() => {
					state.draining = false;
					this.refreshKnowledgeQueue(conv);
					this.scheduleKnowledgeDrain(conv);
				});
		});
	}

	private readonly knowledgeWorkspaces: ProjectWorkspaceStore;
	private readonly knowledgeLibrary: KnowledgeLibrary;

	private knowledgeSourceState() {
		return {
			catalog: this.knowledgeWorkspaces.read(),
			library: this.knowledgeLibrary.read(),
		};
	}

	private async prepareKnowledgeRequest(conv: Conversation, mode: KnowledgeRequestContext["mode"], args: string, rawCommand: string, requestId: string, signal: AbortSignal): Promise<KnowledgeRequestContext> {
		const session = conv.session;
		if (conv.wiki) throw new Error("此命令仅在普通对话中可用");
		if (session.extensionRunner.getCommand(`skill:${mode}`)) throw new Error(`/skill:${mode} 已被其他扩展命令拦截，无法保证知识权限`);
		for (const name of toolsForKnowledgeMode(mode)) if (!validKnowledgeTool(session, name)) throw new Error(`Knowledge tool ${name} is unavailable or replaced`);
		const skill = session.resourceLoader.getSkills().skills.find(item => item.name === mode);
		if (!skill) throw new Error(`Knowledge Skill ${mode} 未加载`);
		readFileSync(skill.filePath, "utf8");
		const state = this.knowledgeSourceState();
		const initial = resolveWorkspaceScope({ cwd: conv.cwd }, state);
		let workspaceId: string | undefined;
		if (initial.issue === "ambiguous_workspace") {
			const options = initial.candidates.map(candidate => `${candidate.name} (${candidate.id})`);
			const selected = await conv.webUi.select("选择本次知识请求的 Workspace", options, { signal });
			if (!selected) throw new Error("已取消知识请求：需要选择 Workspace");
			workspaceId = initial.candidates[options.indexOf(selected)]?.id;
			if (!workspaceId) throw new Error("Workspace 选择已失效");
		} else if (initial.issue) throw new Error(`当前 Workspace 不可用：${initial.issue}`);
		workspaceId ??= initial.scope.workspaceId;
		let scope = resolveWorkspaceScope({ cwd: conv.cwd, workspaceId }, state).scope;
		for (let attempt = 0; attempt < 8; attempt++) {
			try { scope = resolveRequestScope(args, scope); break; }
			catch (error) {
				if (!(error instanceof KnowledgeScopeError) || error.sources.length < 2) throw error;
				const options = error.sources.map(source => `${source.name} — ${source.root}`);
				const selected = await conv.webUi.select("选择限定来源", options, { signal });
				if (!selected) throw new Error("已取消知识请求：限定来源仍有歧义");
				const source = error.sources[options.indexOf(selected)];
				if (!source) throw new Error("来源选择已失效");
				args = args.replace(new RegExp(source.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), source.id);
				if (attempt === 7) throw new Error("未能确定本次检索范围");
			}
		}
		signal.throwIfAborted();
		return {
			mode, requestId, conversationId: conv.id, sessionId: session.sessionId, root: "", rawCommand, skillPath: skill.filePath,
			scope, evidence: conv.knowledge.evidence, evidenceOrder: conv.knowledge.evidenceOrder,
		};
	}

	queryPromptReceipt(requestId: string): PromptResult {
		return promptReceiptsFor(this.stateStore.dataDir).query(this.clientId, requestId);
	}

	/** All transports enter here; claim before attachment, extension or command effects. */
	async prompt(text: string, attachments?: PromptAttachment[], queue = false, requestId?: string, onAccepted?: (ok: boolean) => void, target?: { cwd: string; conversationId: string; sessionId: string }): Promise<void> {
		if (requestId === undefined) { await this.deliverAcceptedPrompt(text, attachments, queue, undefined, onAccepted, undefined); return; }
		const store = promptReceiptsFor(this.stateStore.dataDir);
		const emit = (result: PromptResult) => { this.emit(result); onAccepted?.(result.ok); };
		try {
			const prior = store.begin(this.clientId, requestId, { text, attachments, queue, target }, target ?? { cwd: this.cwd, conversationId: this.conversationId, sessionId: this.session.sessionId });
			if (prior) { emit(prior); return; }
			const acknowledge = (result: PromptResult) => emit(store.finish(this.clientId, result));
			if (this.switchingWorkspace || (target && (target.cwd !== this.cwd || target.conversationId !== this.conversationId || target.sessionId !== this.session.sessionId))) {
				acknowledge({ type: "prompt_result", requestId, ok: false, receipt: "rejected" }); return;
			}
			await this.deliverAcceptedPrompt(text, attachments, queue, requestId, undefined, acknowledge);
		} catch (error) {
			emit({ type: "prompt_result", requestId, ok: false, receipt: "unknown" });
			this.emit({ type: "notice", level: "error", text: `发送回执不可用：${(error as Error).message}` });
		}
	}

	private async deliverAcceptedPrompt(
		text: string,
		attachments?: PromptAttachment[],
		/**
		 * true = followUp: while streaming, queue the prompt and deliver it only
		 * after the WHOLE run finishes (补充 button — "AI 生成结束才发送").
		 * false/undefined = steer: the pi CLI Enter semantic — injected right
		 * after the current turn settles, skipping remaining planned tool calls.
		 */
		queue = false,
		requestId?: string,
		onAccepted?: (ok: boolean) => void,
		onReceipt?: (result: PromptResult) => void,
		fromQueue?: DeferredKnowledgePrompt,
		fromInbox = false,
	): Promise<void> {
		const conv = this.conv;
		const receiptSessionId = conv.session.sessionId;
		const knowledge = parseKnowledgeCommand(text);
		const commandText = knowledge?.normalizedText ?? text;
		const knowledgeRequestId = knowledge ? requestId ?? `${receiptSessionId}:knowledge-${++this.promptTraceSeq}` : requestId;
		let preparedKnowledge: KnowledgeRequestContext | undefined;
		let releaseModels: (() => void) | undefined;
		let sideEffectsStarted = false;
		let acknowledged = false;
		const acknowledge = (ok: boolean, commandExecuted?: boolean) => {
			if (acknowledged || fromQueue) return;
			acknowledged = true;
			if (requestId) (onReceipt ?? (result => this.emit(result)))({ type: "prompt_result", requestId, conversationId: conv.id, sessionId: receiptSessionId, ok, commandExecuted, attachmentsConsumed: ok && !commandExecuted, receipt: ok ? "accepted" : sideEffectsStarted ? "unknown" : "rejected" });
			onAccepted?.(ok);
		};
		const file = conv.session.sessionFile;
		const manual = !conv.wiki && /^\/skill:handoff(?:\s|$)/.test(text.trim());
		if (file && this.handoffs.active(file) !== file) {
			acknowledge(false);
			this.emitNotice("warning", "该会话已交接，请重新打开当前会话。");
			return;
		}
		if (manual) {
			if (!file || !conv.session.messages.some(item => item.role === "user") || !conv.session.resourceLoader.getSkills().skills.some(item => item.name === "handoff")) {
				acknowledge(false); this.emitNotice("warning", "当前会话没有可交接内容或未加载 Handoff。"); return;
			}
			this.handoffRequests.set(conv, { focus: text.trim().slice(14).trim(), manual: true, settled: true, sessionId: conv.session.sessionId });
			acknowledge(true, true);
			if (!this.canHandoff(conv)) this.emitNotice("info", "交接已排队，等待当前会话空闲。");
			await this.tryHandoff(conv);
			return;
		}
		if (file && !fromInbox && (this.handoffs.busy.has(file) || this.drainingHandoffs.has(conv) || this.handoffs.pending(this.clientId, file).length > 0)) {
			try {
				const resolved = resolveNativeAttachments(conv.session, attachments);
				validateEditorSnapshots(conv.cwd, resolved);
				this.handoffs.enqueue({ client: this.clientId, requestId: requestId ?? randomUUID(), source: file, text, attachments: resolved, frozenExcerpts: resolved?.map(item => frozenAttachmentText(item) ?? null), queue });
			} catch (error) {
				acknowledge(false);
				this.emitNotice("error", String(error));
				return;
			}
			acknowledge(true);
			this.emitNotice("info", "消息已排队，交接结束后发送。");
			if (!this.handoffs.busy.has(file)) setImmediate(() => void this.drainHandoff(conv));
			return;
		}
		if (!conv.wiki) this.handoffs.remember(this.handoffSelectionKey(conv.cwd), file);
		const holdForKnowledge = !!knowledge || !!conv.knowledge.active || this.preparingKnowledge.has(conv) || conv.knowledge.pending.length > 0;
		if (!fromQueue && holdForKnowledge && (this.submitting.has(conv) || conv.knowledge.draining || conv.knowledge.active || conv.knowledge.pending.length || conv.session.isStreaming || conv.runRecovery?.pending || conv.knowledge.nativeSteering.length || conv.knowledge.nativeFollowUp.length || (knowledge && conv.tree?.busy))) {
			if (this.quiesceBlocked()) { acknowledge(false); return; }
			conv.knowledge.pending.push({ text, normalizedText: commandText, attachments, queue, requestId });
			this.refreshKnowledgeQueue(conv);
			acknowledge(true);
			if (this.executionTraces.enabled) {
				const hostRequestId = knowledgeRequestId ?? `${receiptSessionId}:host-${++this.promptTraceSeq}`;
				this.executionTraces.promptAccepted(receiptSessionId, conv.id, hostRequestId, "queued");
			}
			this.flushSnapshot();
			this.scheduleKnowledgeDrain(conv);
			return;
		}
		this.submitting.set(conv, (this.submitting.get(conv) ?? 0) + 1);
		const preparation = knowledge ? new AbortController() : undefined;
		if (preparation) this.preparingKnowledge.set(conv, preparation);
		// Plain queued/steering prompts cancel automatic continuation while
		// allowing the interrupted reply to be isolated. Commands may navigate.
		conv.runRecovery?.cancel(false, !parseSlash(commandText));
		try {
			if (this.creatingConversation || this.openingHistory) throw new Error("Conversation is changing; retry when ready");
			if (this.restartingSession) throw new Error("当前会话正在重启，请稍后重试。");
			// Issue #65: a force-rebuilt conversation whose old runtime was
			// disposed must not accept prompts — they would be delivered to a
			// dead session that persists nothing and re-errors every turn.
			// A failed rebuild stays recoverable through /restart, which rebuilds
			// from the original session file without touching the dead session.
			if (conv.rebuilding) {
				if (parseSlash(commandText)?.name !== "restart" || this.forcedResets.has(conv)) throw new Error("当前会话正在强制重建或恢复失败，请输入 /restart 重试或新开对话。");
				sideEffectsStarted = true;
				await this.restartSession(conv.id);
				acknowledge(true, true);
				this.flushSnapshot();
				return;
			}
			if (!["tree", "fork"].includes(parseSlash(commandText)?.name ?? "")) await conv.tree?.waitForVerification();
			const s = conv.session;
			if (parseSlash(commandText)?.name !== "restart") {
				await flushPromptReload(s);
				const promptReloadError = promptReloadStatus(s).reloadError;
				if (promptReloadError) throw new Error(`Native prompt reload failed: ${promptReloadError}`);
			}
			if (this.conv !== conv || conv.session !== s || conv.rebuilding) throw new Error("Conversation changed");
			const extensionCommand = commandText.startsWith("/") && s.extensionRunner.getCommand(commandText.slice(1).split(" ", 1)[0]);
			if (!extensionCommand) { attachments = resolveNativeAttachments(s, attachments); validateEditorSnapshots(this.cwd, attachments); }
			// Native slash commands (see NATIVE_COMMANDS) are executed here and
			// never reach the SDK. Extension / skill / template commands fall
			// through — AgentSession.prompt() handles those itself.
			const slash = parseSlash(commandText);
			if (slash) sideEffectsStarted = true;
			if (slash && (await this.slash.exec(slash.name, slash.args, { conversationId: conv.id, requestId: requestId ?? `reload-${Date.now()}` }))) {
				acknowledge(true, true);
				this.flushSnapshot();
				return;
			}
			// Native commands above are pure config tweaks (no tokens) — allow them
			// even while quiesced. Everything that reaches the SDK is NEW work and
			// is refused until admission reopens.
			if (this.quiesceBlocked()) throw new Error("服务暂停接收消息");
			releaseModels = await this.sources?.acquire(s.modelRuntime);
			if (s.model && this.sources && !this.sources.accepts(s.modelRuntime, s.model.provider, s.model.id)) throw new Error("当前模型来源不可用，请选择其他模型");
			if (!s.isStreaming && s.model) {
				const updated = s.modelRuntime.getModel(s.model.provider, s.model.id);
				if (!updated && this.sources?.owns(s.model.provider)) throw new Error("当前模型已移除，请选择其他模型");
				if (updated && modelConfigurationChanged(updated, s.model)) await s.setModel(updated);
			}
			if (conv.title === DEFAULT_CONV_TITLE && commandText.trim()) {
				const temporary = skillAwareTitleText(commandText).trim().replace(/\s+/g, " ");
				conv.title = temporary.length > 30 ? `${temporary.slice(0, 30)}…` : temporary;
				this.emitConversations();
			}
			// Bundle file context with the question as one native queue item.
			const asides = await buildAttachmentMessages(
				{
					cwd: this.cwd,
					clientId: this.clientId,
					emit: (msg) => this.emit(msg),

					session: this.session,
				},
				extensionCommand ? undefined : attachments,
			);
			await conv.tree?.waitForVerification();
			if (this.conv !== conv || conv.session !== s || conv.rebuilding) throw new Error("Conversation changed");
			if (!s.isStreaming) { conv.toolsExecutedSincePrompt = false; conv.lastTaskEndedAt = undefined; }
			conv.toolTextContinues = 0;
			if (knowledge) {
				preparedKnowledge = await this.prepareKnowledgeRequest(conv, knowledge.mode, knowledge.args, knowledge.normalizedText, knowledgeRequestId!, preparation!.signal);
				if (this.conv !== conv || conv.session !== s || conv.rebuilding) throw new Error("Conversation changed");
				conv.knowledge.active = preparedKnowledge;
			}
			sideEffectsStarted = true;
			try {
				await deliverPrompt(s, commandText, asides, queue, acknowledge, disposition => {
					if (!this.executionTraces.enabled) return;
					const hostRequestId = knowledgeRequestId ?? `${receiptSessionId}:host-${++this.promptTraceSeq}`;
					this.executionTraces.promptAccepted(receiptSessionId, conv.id, hostRequestId, disposition, disposition === "queued" ? (queue ? s.getFollowUpMessages() : s.getSteeringMessages()).at(-1) : undefined, queue ? "followUp" : "steering");
				});
				if (preparedKnowledge) {
					preparedKnowledge.root = s.sessionManager.getBranch().findLast(entry => {
						if (entry.type !== "message" || entry.message.role !== "user") return false;
						const content = entry.message.content;
						const text = typeof content === "string" ? content : content.filter(part => part.type === "text").map(part => part.text).join("\n");
						return text !== TOOL_TEXT_CONTINUE_PROMPT;
					})?.id ?? "";
				}
			} catch (error) {
				if (conv.knowledge.active === preparedKnowledge) conv.knowledge.active = undefined;
				throw error;
			}
		} catch (err) {
			if (conv.knowledge.active === preparedKnowledge) conv.knowledge.active = undefined;
			acknowledge(false);
			this.emit({
				type: "notice",
				level: "error",
				conversationId: conv.id,
				text: `提示发送失败：${(err as Error).message}`,
			});
		} finally {
			const remaining = (this.submitting.get(conv) ?? 1) - 1;
			if (remaining) this.submitting.set(conv, remaining); else this.submitting.delete(conv);
			if (this.handoffRequests.has(conv)) setImmediate(() => void this.tryHandoff(conv));
			if (this.preparingKnowledge.get(conv) === preparation) this.preparingKnowledge.delete(conv);
			this.scheduleKnowledgeDrain(conv);
		}
		releaseModels?.();
		// The active conversation has been continued since it was opened — it
		// must not be dismissed when the user switches away. (Also bumps the
		// per-project "most recently active" order used by set_cwd.)
		conv.promptedSinceActive = true;
		conv.lastActiveAt = Date.now();
		// Fresh run — restart the stall watchdog window.
		conv.lastSdkEventAt = Date.now();
		if (conv.stallNoticed) this.emit({ type: "agent_silence", conversationId: conv.id, phase: "active", since: conv.lastSdkEventAt, activity: "model" });
		conv.stallNoticed = false;
		this.flushSnapshot();
	}

	/**
	 * Turn attached files into custom-message payloads.
	 *
	 * Text files are size-aware: small files are inlined into the message so the
	 * model sees them immediately; large files are passed as a <file path="...">
	 * reference and the model reads them on demand with its read tool (which has
	 * built-in truncation). Images are always passed as image content. Mode
	 * "lines" inlines only a 1-based inclusive line range of the file. Raw
	 * pasted/dropped/uploaded images (attachment.imageData) skip the workspace
	 * path entirely and go straight to the model as image content. Raw uploaded
	 * files (attachment.fileData) are persisted under <dataDir>/uploads/ and
	 * attached as absolute-path references (small text ones are inlined).
	 */

	/**
	 * Hard-abort the running agent (Stop button / global 中断). Tries
	 * session.abort() first; if the run is not idle within
	 * HARD_ABORT_TIMEOUT_MS (model stream ignoring the abort signal), the
	 * conversation's runtime is force-disposed and recreated from the last
	 * persisted session so the chat ALWAYS comes back usable — never stuck
	 * overnight. The notice fires only on the forced-reset path.
	 */
	async abort(): Promise<void> {
		this.handoffRequests.delete(this.conv);
		this.handoffControllers.get(this.conv)?.abort();
		stopRequestCommands(this.conv.session.sessionManager);
		// 只停止当前智能体运行。
		const conv = this.conv;
		const pendingRecovery = conv.runRecovery?.pending;
		conv.runRecovery?.cancel(true);
		this.preparingKnowledge.get(conv)?.abort();
		conv.knowledge.pending = [];
		this.refreshKnowledgeQueue(conv);
		if (!pendingRecovery || !conv.session.isIdle) await this.interruptRun(conv, "已停止");
		conv.runningToolNames.clear();
		if (conv.stallNoticed) this.emit({ type: "agent_silence", conversationId: conv.id, phase: "active", since: Date.now(), activity: "model" });
		conv.stallNoticed = false;
		this.flushSnapshot();
	}

	/** Retry only a silent model request with no tool side effects in this turn. */
	async retrySilentPrompt(conversationId: string, text: string): Promise<void> {
		const conv = this.conv;
		if (conv.id !== conversationId || isRecovering(conv.recovery) || !conv.stallNoticed || conv.toolsExecutedSincePrompt || conv.runningToolNames.size || !text.trim()) {
			this.emit({ type: "notice", level: "warning", text: "当前运行状态已变化，无法手动重试；请检查对话后手动发送。" });
			return;
		}
		const user = conv.session.messages.findLast(m => m.role === "user");
		if (!user || user.role !== "user") return;
		const original = typeof user.content === "string" ? user.content : user.content.every(b => b.type === "text") ? user.content.map(b => b.type === "text" ? b.text : "").join("\n") : undefined;
		if (original !== text) return;
		await this.abort();
		if (this.conv !== conv || isRecovering(conv.recovery) || conv.toolsExecutedSincePrompt || conv.session.messages.findLast(m => m.role === "user")?.timestamp !== user.timestamp) return;
		await this.prompt(text, undefined, false, undefined, undefined, { cwd: conv.cwd, conversationId: conv.id, sessionId: conv.session.sessionId });
	}

	/**
	 * A model sometimes writes a tool call as text (`<invoke …>` / DSML) instead of
	 * calling the tool. The SDK sees a plain answer and the run ends, leaving the task
	 * half done. Ask the model to re-issue it through the tool channel. Loop guard: at most TOOL_TEXT_MAX_CONTINUES reminder per user prompt,
	 * even when a real tool ran between leaks.
	 * The request is a visible user message and the run can be stopped as usual; when
	 * the guard stops it, the recovery card offers a manual retry.
	 */
	private async continueAfterToolText(conv: Conversation): Promise<void> {
		const session = conv.session;
		if (this.disposed || conv.wiki || session.isStreaming || isRecovering(conv.recovery)) return;
		if (conv.queueSteering.length || conv.queueFollowUp.length || this.quiesceBlocked()) return;
		if (conv.toolTextContinues >= TOOL_TEXT_MAX_CONTINUES || (conv.toolTextContinues > 0 && !conv.toolRanSinceContinue)) return;
		const messages = session.messages;
		const userIndex = messages.findLastIndex(message => message.role === "user");
		const last = messages[messages.length - 1];
		if (userIndex < 0 || !last || last.role !== "assistant" || messages.indexOf(last) <= userIndex) return;
		if (last.stopReason === "aborted" || last.stopReason === "error") return;
		if (last.content.some(block => block.type === "toolCall")) return;
		const text = last.content.map(block => block.type === "text" ? block.text : "").join("\n");
		if (!unexecutedToolText(text)) return;
		if (conv.runRecovery && !conv.runRecovery.reserveToolText()) return;
		conv.toolTextContinues += 1;
		conv.toolRanSinceContinue = false;
		try {
			if (conv.session !== session || session.isStreaming || conv.rebuilding) return;
			await deliverPrompt(session, TOOL_TEXT_CONTINUE_PROMPT, [], false, () => {});
		} catch (error) {
			this.emit({ type: "notice", level: "error", conversationId: conv.id, text: `自动继续失败：${(error as Error).message}` });
		}
	}

	/** 插件设置保存结果等需要从 index.ts 发 notice 时用（emit 是私有的）。 */
	emitNotice(level: "info" | "warning" | "error", text: string): void {
		this.emit({ type: "notice", level, text });
	}

	/** Kill only the running bash command(s) — the agent run itself continues
	 *  (the bash tool returns an aborted error and the model moves on). Uses
	 *  the per-client AbortController set registered by
	 *  makeKillableBashTool. */

	/** Interrupt a run: abort, with a force-reset fallback on timeout. */
	private async interruptRun(conv: Conversation, reason: string): Promise<void> {
		const runtime = conv.runtime;
		const current = () => !this.disposed && this.convs.get(conv.id) === conv && conv.runtime === runtime;
		if (!current()) return;

		// The run is only truly stopped when its agent_settled event arrives:
		// session.abort() can return without stopping anything when the run is
		// stuck before the agent even started (e.g. a model stream that never
		// begins), so we watch for agent_settled and force-reset when it never
		// comes — abort 卡住（超时）或空转（结算窗口）两条路都覆盖。
		let ended = false;
		let forced: Promise<void> | undefined;
		const off = conv.session.subscribe((e) => {
			if (e.type === "agent_settled") {
				ended = true;
			}
		});
		const force = () => {
			if (forced) return forced;
			if (!current()) return Promise.resolve();
			return forced = this.forceResetConversation(
				conv,
				`${reason}：运行未终止，已强制重置当前对话`,
			);
		};
		// 1) abort itself hangs (model stream ignores the signal) → hard kill.
		const abortTimer = setTimeout(() => {
			if (!ended) force();
		}, ClientSession.HARD_ABORT_TIMEOUT_MS);
		abortTimer.unref?.();
		// 2) abort itself (Stop semantics: kills the process tree, emits
		//    agent_end with stopReason "aborted" on the normal path).
		try {
			await conv.runtime.session.abort();
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `中止失败：${(err as Error).message}`,
			});
		}
		// 3) abort returned but no agent_settled within the settle window → the
		//    run was stuck before it started; force-reset to recover.
		if (!ended) {
			await new Promise((r) => setTimeout(r, ClientSession.HARD_ABORT_SETTLE_MS));
		}
		clearTimeout(abortTimer);
		off();
		if (!ended) await force();
	}

	/** Force-reset a conversation: dispose the stuck runtime (kills the hung
	 *  model stream / child processes) and rebuild it from the most recent
	 *  persisted session. The conversation record itself is kept (same id,
	 *  same cwd, same serialization caches), so the UI stays attached. */
	private readonly forcedResets = new WeakMap<Conversation, Promise<void>>();
	private forceResetConversation(conv: Conversation, reason: string): Promise<void> {
		const pending = this.forcedResets.get(conv);
		if (pending) return pending;
		const operation = this.rebuildConversation(conv, reason).finally(() => this.forcedResets.delete(conv));
		this.forcedResets.set(conv, operation);
		return operation;
	}

	private async rebuildConversation(conv: Conversation, reason: string): Promise<void> {
		const previous = conv.runtime;
		const current = () => !this.disposed && this.convs.get(conv.id) === conv && conv.runtime === previous;
		if (!current()) return;

		const adopt = async (runtime: AgentSessionRuntime): Promise<void> => {
			if (!current()) {
				await runtime.dispose();
				return;
			}
			conv.runtime = runtime;
			conv.webUi.dispose();
			conv.webUi = new WebUIContext(msg => this.emit(msg), conv.id, () => `${conv.cwd} · ${conv.title}`);
			conv.recovery = {};
			conv.session = runtime.session;
			conv.rebuilding = false;
			this.emit({ type: "notice", level: "warning", text: reason });
			// Rebind the recovered conversation itself, which may be in the background.
			await this.bindSession(conv);
			if (this.disposed || this.convs.get(conv.id) !== conv || conv.runtime !== runtime) return;
			this.emitConversations();
			void this.pushSlashCommands();
		};

		try {
			conv.unsubscribe?.();
			conv.unsubscribe = undefined;

			const manager = conv.session.sessionManager;
			const header = manager.getHeader();
			const wikiManager = conv.wiki && !manager.getSessionFile() ? SessionManager.inMemory(conv.cwd, undefined, [...(header ? [header] : []), ...manager.getEntries()]) : null;
			// Reopen THIS conversation's file. continueRecent() would pick the most
			// recently written session of the project, which may be another open chat.
			const sessionFile = conv.session.sessionFile;
			conv.toolStartTimes.clear();
			// Issue #65: the moment the old runtime is disposed, prompts delivered
			// to it are lost (nothing persists) and every turn re-errors — mark the
			// conversation until a live session is bound back.
			conv.rebuilding = true;
			await previous.dispose();
			if (!current()) return;
			await adopt(await createAgentSessionRuntime(
				this.makeRuntimeFactory(false, undefined, !!conv.wiki),
				{
					cwd: conv.cwd,
					agentDir: this.agentDir,
					sessionManager: wikiManager ?? (sessionFile ? SessionManager.open(sessionFile) : SessionManager.create(conv.cwd)),
				},
			));
		} catch (err) {
			// Issue #65: the old runtime may already be disposed. Keep the
			// conversation marked so prompts are rejected with a clear message
			// instead of reaching a dead session; /restart reopens the original
			// file. No silent switch to a fresh session file.
			if (!current()) return;
			this.emit({
				type: "notice",
				level: "error",
				conversationId: conv.id,
				text: `强制中断后恢复失败：${(err as Error).message}。请输入 /restart 重试或新开对话。`,
			});
		}
	}

	private restartingSession = false;
	/** Recreate only this conversation's native runtime; retain its exact branch and PTYs. */
	async restartSession(conversationId: string): Promise<void> {
		const conv = this.conv;
		if (conv.id !== conversationId || this.switchingWorkspace || this.creatingConversation) throw new Error("对话正在切换或重启，请稍后重试。");
		if (this.quiesceBlocked()) throw new Error("服务暂停接收新操作。");
		// A conversation left broken by a failed force rebuild is reopened from
		// its file: the tree controller still watches the dead runtime.
		const broken = !!conv.rebuilding;
		if (!broken) conv.tree?.assertWritable();
		if (!conv.session.isIdle || isRecovering(conv.recovery)) throw new Error("请先停止当前任务，再重启会话。");
		this.restartingSession = true;
		let replacement: AgentSessionRuntime | undefined;
		try {
			const previous = conv.runtime, model = conv.session.model, thinking = conv.session.thinkingLevel;
			// 重建扩展工厂前刷新模块缓存，否则 jiti 命中 Node 的 ESM/require 缓存，拿到的还是旧扩展代码（issue #64）。
			bumpExtensionModuleCache();
			replacement = await createAgentSessionRuntime(this.makeRuntimeFactory(true, { model, thinkingLevel: thinking }, !!conv.wiki), {
				cwd: conv.cwd, agentDir: this.agentDir,
				sessionManager: broken && conv.session.sessionFile ? SessionManager.open(conv.session.sessionFile) : conv.session.sessionManager,
			});
			if (this.disposed || this.conv !== conv) throw new Error("对话已切换。");
			// A failed force rebuild already disposed the previous runtime;
			// disposing again would re-emit session_shutdown on a stale runner.
			if (!broken) await previous.dispose();
			conv.rebuilding = false;
			conv.unsubscribe?.(); conv.unsubscribe = undefined;
			conv.tree?.dispose(); conv.tree = undefined;
			conv.runtime = replacement; replacement = undefined;
			conv.recovery = {}; conv.treeProjectionRevision = undefined;
			conv.uiMessageCache.clear();
			await this.bindSession(conv);
			await this.pushSlashCommands();
			this.pushSettings(); this.emitConversations(); this.flushSnapshot(true);
			this.emit({ type: "notice", conversationId: conv.id, level: "info", text: "当前会话已重启，历史记录已保留。" });
		} finally {
			try { await replacement?.dispose(); }
			finally { this.restartingSession = false; }
		}
	}

	/** /new delegates session creation and history persistence to the SDK; the Web slot is reused. */
	async startNewSession(): Promise<void> {
		if (this.openingHistory) { this.emitNotice("warning", "等待历史会话恢复完成。"); return; }
		if (this.restartingSession) { this.emitNotice("warning", "当前会话正在重启，请稍后重试。"); return; }
		if (this.conv.tree?.busy) { this.emitNotice("warning", "等待当前切换完成。"); return; }
		if (this.quiesceBlocked()) return;
		const previous = this.conv;
		const model = previous.session.model;
		const thinking = previous.session.thinkingLevel;

		const result = await previous.runtime.newSession();
		if (result.cancelled) return;
		this.sessionExports.invalidate(previous.id);

		previous.unsubscribe?.();
		previous.tree?.dispose();

		const conv = this.makeConversation(previous.runtime, previous.id);
		// IDs and delta sequence remain monotonic within this conversation.
		conv.wiki = previous.wiki;
		conv.deltaSeq = previous.deltaSeq;
		conv.nextMsgId = previous.nextMsgId;
		conv.createdAt = previous.createdAt;
		this.convs.set(conv.id, conv);
		await this.bindSession(conv);
		if (model) await conv.session.setModel(model);
		conv.session.setThinkingLevel(thinking);
		this.invalidateLists();
		this.emitConversations();

		if (previous.stallNoticed) this.emit({ type: "agent_silence", conversationId: conv.id, phase: "active", since: Date.now(), activity: "model" });
		this.flushSnapshot(true);
		void this.pushSlashCommands();
	}

	async newChat(fresh = false, wiki = false, manager?: SessionManager): Promise<boolean> {
		if (this.openingHistory) { this.emitNotice("warning", "等待历史会话恢复完成。"); return false; }
		if (this.restartingSession) { this.emitNotice("warning", "当前会话正在重启，请稍后重试。"); return false; }
		if (this.conv.tree?.busy) { this.emitNotice("warning", "等待当前切换完成。"); return false; }
		if (this.creatingConversation) return false;
		this.creatingConversation = true;
		const previous = this.activeId;
		try {
			if (wiki && manager) {
				const existing = [...this.convs.values()].find(conv => conv.wiki && conv.session.sessionManager.getSessionId() === manager.getSessionId());
				if (existing) { await this.switchConversation(existing.id); return this.activeId === existing.id; }
			}
			await this.createChat(fresh, wiki, manager);
			return this.activeId !== previous;
		}
		finally { this.creatingConversation = false; }
	}

	private async createChat(fresh: boolean, wiki = false, manager?: SessionManager): Promise<void> {
		this.invalidateLists();
		if (this.quiesceBlocked()) return;
		// Reuse an already-open blank conversation instead of piling up new ones
		// on every click: if the active chat has no messages it IS the new chat.
		// Project switching retains warm runtimes, including blank conversations;
		// only a blank belonging to the current project may be reused.
		// "Blank" must mean a genuinely fresh chat: no messages, nothing queued and
		// no run in flight. An extension dialog awaiting an answer or a streaming
		// turn keeps the conversation — it used to be protected only because owning a
		// terminal made it non-blank. Terminals are workspace-owned now, so the
		// real signal is the work itself.
		const isBlank = (c: Conversation): boolean => {
			try {
				return c.session.getSessionStats().totalMessages === 0
					&& !c.session.isStreaming
					&& !c.runRecovery?.pending
					&& !c.webUi.hasPendingDialog()
					&& c.queueSteering.length === 0
					&& c.queueFollowUp.length === 0;
			} catch {
				// session being replaced — treat as used so we don't switch onto it
				return false;
			}
		};
		const active = this.conv;
		if (!fresh && active && !active.wiki && isBlank(active)) {
			this.flushSnapshot();
			return;
		}
		for (const conv of this.convs.values()) {
			if (conv.id === this.activeId) continue;
			if (!fresh && !conv.wiki && conv.cwd === active.cwd && isBlank(conv)) {
				await this.switchConversation(conv.id);
				this.flushSnapshot();
				return;
			}
		}
		// Explicit Wiki new/open retires the outgoing idle runtime after success;
		// its native transcript survives in the independent Wiki history directory.
		// A normal conversation must survive: exiting Wiki mode switches back to
		// the conversation that was active when the user entered.
		if (active?.wiki) {
			const manager = active.session.sessionManager;
			const path = this.wikiChats.settings(this.cwd, manager.getSessionId()).documentPath;
			if (path && active.session.messages.length > 0) this.wikiBlankDocuments.delete(`${this.cwd}\0${path}`);
			else if (path) {
				this.wikiBlankDocuments.set(`${this.cwd}\0${path}`, manager);
				if (this.wikiBlankDocuments.size > 32) this.wikiBlankDocuments.delete(this.wikiBlankDocuments.keys().next().value!);
			}
		}
		const replaceActive = fresh && active && active.wiki && !active.session.isStreaming ? active : null;
		// Cap is per project — conversations of other projects keep their own
		// lists and don't consume this project's slots.
		const openInProject = [...this.convs.values()].filter(
			(c) => c.cwd === this.cwd,
		).length;
		if (openInProject >= MAX_OPEN_CONVERSATIONS && !replaceActive) {
			this.emit({
				type: "notice",
				level: "warning",
				text: `当前项目运行的对话已达上限（${MAX_OPEN_CONVERSATIONS} 个），请先打开某个对话并离开（不继续对话）以移出列表`,
			});
			return;
		}
		// The outgoing conversation is left behind — apply the running-list
		// lifecycle. Removal is deferred until the new chat exists so the active
		// conversation stays valid during the (async) runtime creation.
		const displaced = replaceActive ?? this.displaceActive();
		// Carry the model and thinking level chosen in the active chat over to the
		// new chat so they don't silently revert to the defaults. Some models reject
		// the default "off" level (e.g. always-thinking GLM), so this matters for Wiki.
		const prevModel = this.conv.session.agent.state.model ?? null;
		const prevThinking = this.conv.session.thinkingLevel;
		try {
			const conversationId = this.nextConversationId();
			const runtime = await createAgentSessionRuntime(
				this.makeRuntimeFactory(false, undefined, wiki),
				{
					cwd: this.cwd,
					agentDir: this.agentDir,
					sessionManager: manager ?? (wiki ? SessionManager.create(this.cwd, this.wikiChats.directory(this.cwd)) : SessionManager.create(this.cwd)),
				},
			);
			const conv = this.makeConversation(runtime, conversationId);
			conv.wiki = wiki;
			this.convs.set(conv.id, conv);
			this.activeId = conv.id;
			if (displaced) this.removeConversation(displaced.id);
			await this.bindSession();
			// New session seeds with the ModelRuntime default model — restore the
			// model the user had selected in the previous chat.
			if (prevModel && this.sharedModelRuntime) {
				try {
					await this.session.setModel(prevModel);
				} catch {
					// model no longer resolvable — keep the default
				}
			}
			// setModel applied the default level for the model; restore the chosen one (clamped by the SDK).
			if (prevModel) this.session.setThinkingLevel(prevThinking);
			this.emitConversations();

			// The new runtime re-discovered skills/templates — refresh the catalog
			// so the picker stops showing the previous runtime's list.
			void this.pushSlashCommands();
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `新建对话失败：${(err as Error).message}`,
			});
		}
		this.flushSnapshot();
		this.pushTerminals();
	}

	/**
	 * The active conversation is being left (new_chat / switch_conversation /
	 * set_cwd). Runs the running-list lifecycle:
	 *
	 * - streaming, recovering, or handling a Bash command → keep the runtime: ensure it is listed;
	 * - idle + listed + continued → keep it (the user did continue it);
	 * - idle + just-viewed (never prompted this visit) → ALSO kept listed, as
	 *   long as the owning project is under its MAX_OPEN_CONVERSATIONS cap.
	 *   Disposing on every glance meant switching back to a project you'd only
	 *   looked at (not typed into) paid a full cold restart — a fresh
	 *   AgentSessionRuntime + SessionManager.continueRecent() disk resume —
	 *   every single time. That cost is real on any
	 *   platform but lands hardest on Windows (slower fs I/O, AV scanning
	 *   every spawned process/file, ConPTY init), which is what made "project
	 *   switching" itself feel slow rather than just the first visit. Idle
	 *   conversations are cheap to hold (no streaming, no PTYs of their own) —
	 *   bounding by the existing per-project cap keeps memory use where it
	 *   already was allowed to go, just makes it more likely to actually get there.
	 * - only over-cap does the caller now actually drop it (returns it so
	 *   removal happens after the active conversation has been switched away).
	 *
	 * Terminals are NOT a keep-warm reason: they belong to the workspace, so
	 * disposing an idle conversation cannot harm a running shell.
	 */
	private displaceActive(): Conversation | null {
		const conv = this.conv;
		if (conv.session.isStreaming || conv.runRecovery?.pending || hasRunningCommand(conv.session.sessionManager)) {
			conv.listed = true;
			return null;
		}
		if (conv.wiki) return conv;
		if (conv.listed && conv.promptedSinceActive) return null;
		// Idle and never continued this visit — still worth keeping warm
		// (see above) unless doing so would push this project over its cap,
		// in which case free the slot the old way.
		const openInProject = [...this.convs.values()].filter(
			(c) => c.cwd === conv.cwd,
		).length;
		if (openInProject < MAX_OPEN_CONVERSATIONS) {
			conv.listed = true;
			return null;
		}
		return conv;
	}

	/** Remove a conversation from the running list and free its runtime. The
	 *  session stays persisted on disk, so it remains recoverable from the
	 *  history list. Never removes the active conversation. */
	async retireWikiSession(id: string): Promise<void> {
		if (this.wikiSessionBusy(id)) throw new Error("Wiki conversation has running tasks");
		for (const conv of [...this.convs.values()]) {
			if (conv.wiki && conv.session.sessionManager.getSessionId() === id) {
				if (conv.id === this.activeId) throw new Error("Wiki conversation is active");
				await this.removeConversation(conv.id);
			}
		}
	}

	private removeConversation(id: string): Promise<void> {
		const conv = this.convs.get(id);
		if (!conv || id === this.activeId) return Promise.resolve();
		conv.runRecovery?.dispose();

		conv.tree?.dispose();
		conv.webUi.dispose();
		this.sessionExports.invalidate(id);
		this.convs.delete(id);

		// Terminals are workspace-owned: disposing a conversation releases its
		// runtime only. Idle workspace slots are reclaimed separately, and never
		// while they still own a live PTY.
		this.terminalRegistry.reap();
		conv.unsubscribe?.();
		conv.unsubscribe = undefined;
		return conv.runtime.dispose().catch(() => {});
	}

	/** Switch the ACTIVE conversation without interrupting any other chat. */
	async switchConversation(id: string): Promise<void> {
		if (this.openingHistory) { this.emitNotice("warning", "等待历史会话恢复完成。"); return; }
		if (this.restartingSession) { this.emitNotice("warning", "当前会话正在重启，请稍后重试。"); return; }
		if (this.conv.tree?.busy) { this.emitNotice("warning", "等待当前切换完成。"); return; }
		if (!this.convs.has(id) || id === this.activeId) return;
		const displaced = this.displaceActive();
		this.activeId = id;
		if (!this.conv.wiki) this.handoffs.remember(this.handoffSelectionKey(this.conv.cwd), this.conv.session.sessionFile);
		setImmediate(() => void this.drainHandoff(this.conv));
		this.scheduleKnowledgeDrain(this.conv);
		this.cwd = this.conv.cwd;
		// All listed conversations share the current project's cwd, so this is
		// normally a no-op — kept defensive for stale clients.
		if (displaced) this.removeConversation(displaced.id);
		this.conv.promptedSinceActive = false;
		this.conv.lastActiveAt = Date.now();
		this.webUi.refresh();
		this.emitConversations();

		// The switched-to conversation has its own runtime (own resource cache).
		void this.pushSlashCommands();
		this.flushSnapshot();
		this.pushTerminals();
	}

	/** Push the current project's running-conversation list to the client. */
	private emitConversations(): void {
		const conversations: ConversationSummary[] = [];
		for (const conv of this.convs.values()) {
			// Wiki history stays out of the project list. Keep only running Wiki
			// tasks reachable so users can stop a background run.
			if (conv.wiki && !conv.session.isStreaming && !conv.runRecovery?.pending) continue;
			// Always include the active conversation. A fresh session has no
			// transcript yet, so history cannot provide its sidebar row.
			if (conv.cwd !== this.cwd || (!conv.listed && conv.id !== this.activeId)) continue;
			let messageCount = 0;
			let isStreaming = false;
			try {
				messageCount = conv.session.getSessionStats().totalMessages;
				isStreaming = conv.session.isStreaming || !!conv.runRecovery?.pending;
			} catch {
				// session being replaced — report defaults
			}
			conversations.push({
				branchPoints: conv.tree?.refresh().branchPoints,
				parentSessionPath: conv.session.sessionManager.getHeader()?.parentSession,
				id: conv.id,
				createdAt: conv.createdAt,
				title: conv.title,
				cwd: conv.cwd,
				messageCount,
				isStreaming,
				// resolve() so it is byte-comparable with the paths
				// SessionManager.list() reports to the client — the two are
				// compared as plain strings there, and an unnormalized form
				// here would make the dedup silently miss.
				sessionFile: conv.session.sessionFile
					? resolve(conv.session.sessionFile)
					: undefined,
			});
		}
		this.emit({
			type: "conversations",
			conversations,
			activeId: this.activeId,
		});
	}

	/** List persisted sessions for this client, newest first. */
	/** The client asked for the session list at least once (lazy loading) —
	 *  background refreshes only re-push when this is true, so a mobile
	 *  client that never opened the panel never pays the disk scan. */
	private sessionsRequested = false;
	private sessionQueries = new QueryCache<SessionSummary[]>(5_000);
	private projectQueries = new QueryCache<DiskProjectSummary[]>(30_000, 1);
	private invalidateLists(): void {
		this.sessionQueries.clear();
		this.projectQueries.clear();
	}

	/** Wiki clients and ordinary history opening share this switch guard. */
	private wikiClient = false;
	private openingHistory = false;

	async refreshSessions(): Promise<void> {
		this.sessionsRequested = true;
		await this.pushSessions();
	}

	private readonly branchCounts = new SessionBranchCounts();
	private async pushSessions(): Promise<void> {
		if (!this.sessionsRequested) return;
		const cwd = this.cwd;
		try {
			// Sessions live in the SDK default per-project dir
			// (<agentDir>/sessions/--<cwd>--/), the same files the pi CLI/TUI
			// use — one listing covers every conversation of the current folder.
			const sorted = await this.sessionQueries.get(cwd, async () => {
				const infos = await SessionManager.list(cwd);
				// SDK SessionInfo includes allMessagesText. Retain only UI summaries.
				const sessions = new Map<string, SessionSummary>();
				const selected = infos.sort((a, b) => b.created.getTime() - a.created.getTime()).slice(0, 200);
				const counts = await this.branchCounts.getMany(selected.map(info => resolve(info.path)));
				for (const [index, info] of selected.entries()) {
					const path = resolve(info.path);
					sessions.set(path, {
						path, name: info.name, firstMessage: info.firstMessage,
						parentSessionPath: info.parentSessionPath,
						branchPoints: counts[index],
						messageCount: info.messageCount, modified: info.modified.getTime(),
						created: info.created.getTime(), source: "web",
					});
				}
				// 创建时间新→旧；条目位置此后固定（UI 不再按选中/活动重排）。
				return [...sessions.values()].sort((a, b) => b.created - a.created).slice(0, 200);
			}, () => { if (this.cwd === cwd) void this.pushSessions(); });
			this.emit({ type: "sessions", cwd, sessions: sorted });
		} catch {
			this.emit({ type: "sessions", cwd, sessions: [] });
		}
	}

	/** Remove an entry from the client's recent-project list (UI state only). */
	async removeProject(path: string): Promise<void> {
		this.invalidateLists();
		this.stateStore.removeProject(this.clientId, path);
		await this.pushProjects();
	}

	/** Permanently delete a persisted session transcript file (history list ✕). */
	async deleteSession(path: string): Promise<void> {
		this.invalidateLists();
		try {
			const abs = resolve(path);
			// Guardrail: only transcripts under the shared sessions root
			// (<agentDir>/sessions/) may be deleted — never arbitrary files.
			const sessionsRoot = resolve(this.agentDir, "sessions");
			if (!abs.startsWith(sessionsRoot + sep)) {
				this.emit({
					type: "notice",
					level: "error",
					text: "只能删除会话目录中的对话记录",
				});
				return;
			}
			// Warm, idle runtimes are caches, not active use. Protect actual work
			// before releasing any matching runtimes and deleting the transcript.
			const activePath = this.handoffs.active(abs);
			this.handoffs.assertInboxEmpty(activePath);
			if (this.handoffs.busy.has(activePath) || [...this.handoffs.peers].some(blocks => blocks !== this.peerBlocksHandoff && blocks(activePath))) throw Error("Conversation in use");
			const owners = [...this.convs.values()].filter((conv) =>
				conv.session.sessionFile && this.handoffs.active(conv.session.sessionFile) === activePath);
			for (const conv of owners) {
				if (
					conv.session.isStreaming ||
					conv.queueSteering.length > 0 || conv.queueFollowUp.length > 0
				) {
					this.emit({
						type: "notice",
						level: "warning",
						text: conv.id === this.activeId
							? "当前对话仍在运行，请先停止任务再删除"
							: "该对话仍有后台任务，请先停止任务再删除",
					});
					return;
				}
			}
			// Terminals are no longer a reason to block: they belong to the project
			// workspace, so deleting a chat leaves every PTY (and its scrollback)
			// exactly as it was. Issue #194's confirm window retired with that coupling.
			// The ACTIVE conversation cannot release its own runtime: leave it first
			// (most recently used sibling of this project, else a fresh chat) so the
			// user no longer has to switch away by hand before closing a chat. The
			// second read catches a sibling that shares this transcript: removing it
			// while active would silently keep its runtime and delete its file.
			const activeOwner = owners.find((conv) => conv.id === this.activeId);
			if (activeOwner) {
				const left = await this.leaveForRemoval(activeOwner);
				if (left && !owners.some((conv) => conv.id === this.activeId)) {
					// left behind — proceed
				} else {
					this.emit({
						type: "notice",
						level: "warning",
						text: "当前对话暂时无法离开，请稍后重试删除",
					});
					return;
				}
			}
			await Promise.all(owners.map((conv) => this.removeConversation(conv.id)));
			this.handoffs.removeChain(abs);
			rmSync(abs, { force: true });
			this.emitConversations();
			await this.refreshSessions();
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `删除会话失败：${(err as Error).message}`,
			});
		}
	}

	/** Move off `target` because it is about to be removed.
	 *
	 * The active conversation owns the session/render target, so it cannot be
	 * released while active. Prefer a sibling of the same project (its runtime is
	 * already warm, so this is a pure slot change), otherwise start a fresh chat;
	 * the caller removes `target` once `activeId` points somewhere else.
	 * Returns false when neither route worked (busy switching, quiesce, …). */
	private async leaveForRemoval(target: Conversation): Promise<boolean> {
		const sibling = [...this.convs.values()]
			.filter((conv) => conv.id !== target.id && conv.cwd === this.cwd && !conv.wiki)
			.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
		if (sibling) await this.switchConversation(sibling.id);
		if (this.activeId !== target.id) return true;
		await this.newChat(true);
		return this.activeId !== target.id;
	}

	async browseDirs(path?: string): Promise<void> {
		return browseDirs(path, (msg) => this.emit(msg));
	}

	/** Rename a persisted session (history list ✎).
	 *
	 * The display name lives in the transcript itself as a `session_info`
	 * entry, so renaming means appending one via the SDK rather than touching
	 * any sidecar state — `SessionManager.list()` already surfaces the latest
	 * one as `SessionInfo.name`, which is what the panel renders. An empty
	 * name clears it and the list falls back to the first user message.
	 */
	async renameSession(path: string, name: string): Promise<void> {
		this.invalidateLists();
		try {
			const abs = resolve(path);
			// Same guardrail as deleteSession: only transcripts under the
			// shared sessions root may be written, never arbitrary files.
			const sessionsRoot = resolve(this.agentDir, "sessions");
			if (!abs.startsWith(sessionsRoot + sep)) {
				this.emit({
					type: "notice",
					level: "error",
					text: "只能重命名会话目录中的对话记录",
				});
				return;
			}
			const activeFile = this.handoffs.active(abs);
			const trimmed = name.trim().slice(0, 120);
			// A live conversation holds its own SessionManager on this file;
			// append through that one so the two don't fight over the tail.
			const liveConv = [...this.convs.values()].find(
				(conv) => conv.session.sessionFile === activeFile,
			);
			if (liveConv) {
				liveConv.tree?.assertWritable();
				liveConv.session.sessionManager.appendSessionInfo(trimmed);
				liveConv.title = trimmed || conversationTitle(liveConv.session);
				this.emitConversations();
			} else {
				SessionManager.open(activeFile).appendSessionInfo(trimmed);
			}
			await this.refreshSessions();
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `重命名会话失败：${(err as Error).message}`,
			});
		}
	}

	/** Open a persisted session as the active conversation (from listSessions).
	 *
	 * A persisted-session click must follow the same ownership rule as
	 * new_chat/switch_conversation: every open conversation keeps its own
	 * runtime. AgentSessionRuntime.switchSession() tears down (and aborts) the
	 * current runtime, which would otherwise stop a response merely because the
	 * user opened history while it was streaming.
	 */
	async switchSession(path: string): Promise<boolean> {
		if (this.wikiClient || this.activeIsWiki) { this.emitNotice("warning", "请在知识库中恢复文档会话。"); return false; }
		if (this.openingHistory || this.restartingSession) { this.emitNotice("warning", "当前会话正在切换，请稍后重试。"); return false; }
		if (this.conv.tree?.busy) { this.emitNotice("warning", "等待当前切换完成。"); return false; }
		if (this.quiesceBlocked()) return false;
		let openedRuntime: AgentSessionRuntime | null = null;
		let installed = false;
		let candidate: Conversation | undefined;
		let previous: Conversation | undefined;
		let previousCwd = this.cwd;
		let previousListed = false;
		try {
			const targetPath = this.handoffs.active(path);

			// A session may already be open in the running-conversation map. Reuse it
			// instead of creating a second writer for the same JSONL transcript.
			for (const conv of this.convs.values()) {
				const sessionFile = conv.session.sessionFile;
				if (sessionFile && resolve(sessionFile) === targetPath) {
					if (!isSessionDirectory(conv.cwd)) throw new Error("该会话仍绑定失效目录，请恢复原目录后重新打开。");
					await this.switchConversation(conv.id);
					return true;
				}
			}

			const sourceStat = statSync(targetPath);
			if (!sourceStat.isFile() || sourceStat.size === 0) throw new Error("会话文件已失效，请刷新历史列表。");
			const base = this.handoffs.ancestors(targetPath)[0]?.source;
			const sessionManager = SessionManager.open(targetPath, base ? dirname(base) : undefined);
			const targetCwd = sessionManager.getCwd();
			if (!isSessionDirectory(targetCwd)) throw new Error("原项目目录已失效，请恢复原目录后重新打开此会话。");
			const conversationId = this.nextConversationId();
			openedRuntime = await createAgentSessionRuntime(
				this.makeRuntimeFactory(),
				{
					cwd: targetCwd,
					agentDir: this.agentDir,
					sessionManager,
				},
			);

			// Only displace the old active conversation after the replacement runtime
			// is known-good. This keeps a failed history open entirely non-destructive.
			const oldListed = this.conv.listed;
			previous = this.conv;
			previousCwd = this.cwd;
			previousListed = oldListed;
			const displaced = this.displaceActive();
			const openInProject =
				[...this.convs.values()].filter((c) => c.cwd === targetCwd).length +
				1 -
				(displaced?.cwd === targetCwd ? 1 : 0);
			if (openInProject > MAX_OPEN_CONVERSATIONS) {
				// displaceActive() may have promoted a streaming conversation into the
				// running list. Roll that presentation-only mutation back because no
				// switch will take place.
				this.conv.listed = oldListed;
				await openedRuntime.dispose();
				openedRuntime = null;
				this.emit({
					type: "notice",
					level: "warning",
					text: `当前项目运行的对话已达上限（${MAX_OPEN_CONVERSATIONS} 个），请先打开某个对话并离开（不继续对话）以移出列表`,
				});
				return false;
			}

			const conv = this.makeConversation(
				openedRuntime,
				conversationId,
			);
			// Deliberately resumed — must not be dismissed when the user later
			// switches away without sending a new message.
			conv.promptedSinceActive = true;
			candidate = conv;
			this.openingHistory = true;
			this.convs.set(conv.id, conv);
			this.activeId = conv.id;
			this.cwd = targetCwd;
			await this.bindSession(conv);
			installed = true;
			openedRuntime = null;
			if (displaced) this.removeConversation(displaced.id);
			this.conv.lastActiveAt = Date.now();
			this.webUi.refresh();
			this.emitConversations();

			this.pushTerminals();
			// The restored conversation has a fresh project-bound resource cache.
			void this.pushSlashCommands();
			return true;
		} catch (err) {
			if (candidate && !installed) {
				if (previous && this.activeId === candidate.id) { this.activeId = previous.id; this.cwd = previousCwd; previous.listed = previousListed; }
				candidate.unsubscribe?.(); candidate.tree?.dispose(); candidate.webUi.dispose();
				this.convs.delete(candidate.id);
				if (!this.disposed) { this.emitConversations(); this.pushTerminals(); }
			}
			if (openedRuntime) await openedRuntime.dispose().catch(() => {});
			this.emit({
				type: "notice",
				level: "error",
				text: `切换会话失败：${(err as Error).message}`,
			});
			return installed;
		} finally { this.openingHistory = false; this.flushSnapshot(); }
	}

	/**
	 * Map a rendered user-message id (`u-<timestamp>-<seq>`, assigned in
	 * serialize.ts) back to its append-only session entry id. The seq handles
	 * two user messages sharing the same millisecond timestamp.
	 */
	private resolveUserMessageEntryId(messageId: string): string | null {
		const m = /^u-(\d+)(?:-(\d+))?$/.exec(messageId);
		if (!m) return null;
		const ts = Number(m[1]);
		const seq = m[2] ? Number(m[2]) : 1;
		let count = 0;
		// Resolve against the compaction-aware current leaf path — the same list
		// the UI renders (state.messages). Scanning the whole file (getEntries)
		// could match a summarized entry or one on a different branch.
		for (const entry of this.session.sessionManager.buildContextEntries()) {
			if (entry.type !== "message") continue;
			const msg = (entry as unknown as { message?: AgentMessage }).message;
			if (!msg || msg.role !== "user" || msg.timestamp !== ts) continue;
			count += 1;
			if (count === seq) return entry.id;
		}
		return null;
	}

	/** Re-ask on a native in-file branch by default; an explicit choice or UI
	 * preference preserves the separate-file fork behavior. Attachments travel
	 * through prompt() again because their original asides remain on the old path. */
	async editMessage(
		messageId: string,
		text: string,
		attachments?: Parameters<ClientSession["prompt"]>[1],
		options: { conversationId?: string; entryId?: string; newSession?: boolean } = {},
	): Promise<void> {
		if (this.quiesceBlocked()) return;
		const trimmed = text.trim();
		if (!trimmed) {
			this.emit({
				type: "notice",
				level: "warning",
				text: "编辑内容为空，已取消",
			});
			this.flushSnapshot();
			return;
		}
		const conv = this.conv;
		if (options.conversationId && options.conversationId !== conv.id) return;
		const entryId = options.entryId ?? this.resolveUserMessageEntryId(messageId);
		if (!entryId) {
			this.emit({
				type: "notice",
				level: "error",
				text: "找不到要编辑的消息（可能已被压缩或不在当前分支）",
			});
			this.flushSnapshot();
			return;
		}
		try {
			attachments = resolveNativeAttachments(conv.session, attachments);
			validateEditorSnapshots(this.cwd, attachments);
			// Preserve the model the user had selected — fork() seeds a new
			// branch with the ModelRuntime default model otherwise.
			const prevModel = this.session.agent.state.model ?? null;
			conv.tree?.assertWritable();
			const entry = conv.session.sessionManager.getEntry(entryId);
			if (entry?.type !== "message" || entry.message.role !== "user") throw new Error("只能编辑用户消息。");
			const newSession = options.newSession ?? this.settingsSvc.current.editResendNewSession ?? false;
			let status = "error";
			const context = { conversationId: conv.id, reqId: `edit-${randomUUID()}` };
			await conv.tree?.request(newSession
				? { type: "session_fork", ...context, entryId, position: "before" }
				: { type: "tree_navigate", ...context, targetId: entryId, summary: "none" }, result => { status = result; });
			if (status !== "ok" || this.conv !== conv) return;
			await conv.tree?.waitForVerification();
			if (newSession && prevModel && this.sharedModelRuntime) {
				try { await conv.session.setModel(prevModel); } catch { /* Keep the runtime default if unavailable. */ }
			}
			await conv.tree?.waitForVerification();
			if (this.conv !== conv) return;
			await this.prompt(trimmed, attachments);
			if (newSession) this.emit({
				type: "notice",
				level: "info",
				text: "已从该问题重新提问（原对话保留在会话列表中）",
			});
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `编辑重问失败：${(err as Error).message}`,
			});
		}
		this.flushSnapshot();
	}

	/**
	 * Push the recent-project list (persisted per client, merged with every cwd
	 * that has persisted sessions in this client's session store — so workspaces
	 * opened before the recent-list feature existed still show up).
	 */
	async pushProjects(): Promise<void> {
		try {
			const saved = this.stateStore.get(this.clientId);
			const removedProjects = new Set(
				this.stateStore.getRemovedProjects(this.clientId),
			);
			const all = await this.projectQueries.get("all", async () => {
				const newest = new Map<string, Omit<DiskProjectSummary, "path">>();
				for (const info of await SessionManager.listAll()) {
					if (!info.cwd) continue;
					const previous = newest.get(info.cwd);
					newest.set(info.cwd, {
						lastUsed: Math.max(previous?.lastUsed ?? 0, info.modified.getTime()),
						conversationCount: (previous?.conversationCount ?? 0) + 1,
						// 首次添加锚点：该 cwd 下最早的会话创建时间。
						firstAdded: Math.min(
							previous?.firstAdded ?? Number.MAX_SAFE_INTEGER,
							info.created.getTime(),
						),
					});
				}
				return [...newest].map(([path, summary]) => ({ path, ...summary }));
			}, () => { void this.pushProjects(); });
			// Only keep directories that still exist — a deleted/unmounted workspace
			// is useless in the picker. Tombstoned entries (explicitly removed by
			// the user) stay hidden even though session files still mention them.
			// Order is most recently used/activity first (mergeProjectSummaries).
			const projects = mergeProjectSummaries(
				saved.projects.filter((p) => existsSync(p.path)),
				all.filter((p) => existsSync(p.path)),
				removedProjects,
			);
			this.stateStore.rememberDisplayedProjects(this.clientId, projects);
			this.emit({ type: "projects", projects });
		} catch {
			this.emit({ type: "projects", projects: [] });
		}
	}

	/** List a workspace directory (relative to the configured cwd). */
	async listFiles(relPath?: string): Promise<void> {
		return this.files.listFiles(relPath);
	}

	checkConversationFiles(cwd: string, reqId: number, paths: string[]): void {
		const current = this.cwd;
		this.emit({ type: "conversation_files_checked", cwd, reqId, paths: cwd === current && Array.isArray(paths) ? existingConversationFiles(current, paths) : [] });
	}

	/** 全局搜索：递归文件名匹配（结果经 search_files_result 回推，reqId 匹配）。 */
	async searchFiles(query: string, reqId: number): Promise<void> {
		return this.files.searchFiles(query, reqId);
	}

	/** 代码搜索：ripgrep 分批回推 search_content_result，新请求会终止旧进程。 */
	searchContent(msg: Extract<ClientMessage, { type: "search_content" }>): void {
		const query = typeof msg.query === "string" ? msg.query.slice(0, 500) : "";
		const include = Array.isArray(msg.include) ? msg.include.filter((glob): glob is string => typeof glob === "string").slice(0, 20) : [];
		this.codeSearch.search(this.conv?.cwd ?? this.cwd, msg.reqId, { query, caseSensitive: !!msg.caseSensitive, wholeWord: !!msg.wholeWord, regex: !!msg.regex, include });
	}

	/** SCM 只读查询（结构化 JSON，reqId 匹配）。 */
	async gitBranch(): Promise<void> { return this.files.gitBranch(); }

	async scmQuery(
		kind: "status" | "history" | "filediff" | "commit" | "diff",
		reqId: number,
		arg?: { path?: string; hash?: string; scope?: "branch" | "work"; base?: string },
	): Promise<void> {
		return this.files.scmQuery(kind, reqId, arg);
	}

	/** Read a workspace file for the preview panel (size-capped, binary-safe). */
	async readFile(relPath: string, options?: FileReadOptions): Promise<void> {
		return this.files.readFile(relPath, options);
	}

	/** Save text from the file preview panel within the active workspace. */
	async writeFile(relPath: string, text: string, options?: { requestId?: string; cwd?: string; expectedVersion?: string; force?: boolean }): Promise<void> {
		return this.files.writeFile(relPath, text, options);
	}

	async cycleModel(): Promise<void> {
		try {
			this.conv.tree?.assertWritable();
			await this.session.cycleModel();
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `切换模型失败：${(err as Error).message}`,
			});
		}
		this.flushSnapshot();
	}

	/**
	 * Path completion for the cwd input: expand ~/relative paths, list the parent
	 * directory, and return prefix matches (dirs first, capped).
	 */
	async completePath(input: string): Promise<void> {
		return this.files.completePath(input);
	}

	private cwdQueue: { path: string; id?: string; source?: "ui"; done: () => void } | null = null;
	private cwdSwitchRunning = false;
	get switchingWorkspace(): boolean { return this.cwdSwitchRunning || this.restartingSession || this.openingHistory; }

	async setCwd(path: string, id?: string, source?: "ui"): Promise<void> {
		if (this.restartingSession || this.openingHistory) {
			if (id) this.emit({ type: "cwd_result", requestId: id, cwd: this.cwd, ok: false, error: "当前会话正在重启，请稍后重试。" });
			else this.emitNotice("warning", "当前会话正在重启，请稍后重试。");
			return;
		}
		if (this.conv.tree?.busy) { this.emitNotice("warning", "等待当前切换完成。"); return; }
		return new Promise<void>((done) => {
			if (this.cwdQueue) {
				if (this.cwdQueue.id) this.emit({ type: "cwd_result", requestId: this.cwdQueue.id, cwd: this.cwd, ok: false, error: "superseded" });
				this.cwdQueue.done();
			}
			this.cwdQueue = { path, id, source, done };
			void this.drainCwdQueue();
		});
	}

	private async drainCwdQueue(): Promise<void> {
		if (this.cwdSwitchRunning) return;
		this.cwdSwitchRunning = true;
		try {
			while (this.cwdQueue) {
				const next = this.cwdQueue;
				this.cwdQueue = null;
				await this.commitCwd(next.path, next.id, next.source);
				next.done();
			}
		} finally { this.cwdSwitchRunning = false; }
	}

	private async commitCwd(newCwd: string, requestId?: string, source?: "ui"): Promise<void> {
		const startedAt = Date.now();
		try {
			const { resolve } = await import("node:path");
			// Watchers change only after the target has been prepared.
			const fs = await import("node:fs/promises");
			const abs = resolve(newCwd);
			const st = await fs.stat(abs);
			if (!st.isDirectory()) {
				throw new Error("路径不是目录");
			}
			if (abs === this.cwd) {
				if (requestId) this.emit({ type: "cwd_result", requestId, cwd: abs, ok: true });
				this.flushSnapshot(true);
				return;
			}

			// The outgoing conversation is left behind — apply the running-list
			// lifecycle (removal is deferred until the active conversation is
			// safely switched away).
			// Prefer the target project's own most recently active conversation;
			// only create a fresh one (resuming its most recent session) when the
			// project has none open yet.
			let target: Conversation | undefined;
			for (const c of this.convs.values()) {
				if (
					c.cwd === abs && !c.wiki &&
					(!target || c.lastActiveAt > target.lastActiveAt)
				) {
					target = c;
				}
			}

			if (target) {
				const displaced = this.displaceActive();
				this.activeId = target.id;
				if (displaced) this.removeConversation(displaced.id);
			} else {
				// First visit to this project: resume its most recent session.
				const conversationId = this.nextConversationId();
				const newRuntime = await createAgentSessionRuntime(
					this.makeRuntimeFactory(),
					{
						cwd: abs,
						agentDir: this.agentDir,
						sessionManager: this.resumeHandoff(SessionManager.continueRecent(abs)),
					},
				);
				const conv = this.makeConversation(newRuntime, conversationId);
				this.convs.set(conv.id, conv);
				try {
					await this.bindSession(conv);
				} catch (error) {
					this.removeConversation(conv.id);
					throw error;
				}
				const displaced = this.displaceActive();
				this.activeId = conv.id;
				if (displaced) this.removeConversation(displaced.id);
				for (const d of newRuntime.diagnostics) {
					if (d.type !== "info") {
						this.emit({ type: "notice", level: d.type, text: d.message });
					}
				}
			}

			this.conv.promptedSinceActive = false;
			this.conv.lastActiveAt = Date.now();
			this.cwd = abs;
			this.scheduleKnowledgeDrain(this.conv);
			this.files.unwatchGit();
			this.files.unwatchDir();
			if (source !== "ui") {
				const targetSession = this.session;
				try {
					await this.conv.tree?.waitForVerification();
					if (this.session === targetSession) targetSession.sessionManager.appendCustomEntry("pi-harness:cwd-switch", { cwd: abs });
				}
				catch { /* A transcript write failure must not turn a completed switch into an error. */ }
			}
			const preparedAt = Date.now();
			this.flushSnapshot(true);
			this.pushTerminals();
			if (requestId) this.emit({ type: "cwd_result", requestId, cwd: abs, ok: true,
				timing: { startedAt, preparedAt, snapshotAt: Date.now() },
			});
			// 工作区跟随型插件（编辑器文件树等）同步切根。
			try {
				this.onCwdChanged?.(abs);
			} catch {
				/* 钩子异常不影响主流程 */
			}
			// Remember the new workspace (restore target + recent-project entry).
			this.stateStore.remember(this.clientId, abs);
			void this.pushProjects();
			this.webUi.refresh();
			this.emitConversations();

			// Skills / prompt templates are project-bound — refresh the catalog.
			void this.pushSlashCommands();
			void this.refreshSessions();
			// Commands are per-project (.pi/commands.json in the current cwd).
			void this.listCommands();
			return;
		} catch (err) {
			if (requestId) this.emit({ type: "cwd_result", requestId, cwd: this.cwd, ok: false, error: (err as Error).message });
			this.emit({
				type: "notice",
				level: "error",
				text: `切换工作目录失败：${(err as Error).message}`,
			});
		}
		this.flushSnapshot(true);
	}

	async syncModelSources(source?: import("./protocol.js").ModelSourceId, enabled?: boolean, restore?: boolean) {
		try { await this.sources?.sync(source, enabled, restore); await this.modelAdmin.listModelsConfig(); await this.listModels(); this.flushSnapshot(); }
		catch { this.emit({ type: "notice", level: "error", text: "模型来源同步失败，请检查同步存储和来源配置" }); }
	}

	/** List models that have valid authentication configured. */
	async listImageModels(msg: Extract<ClientMessage, { type: "get_image_models" }>): Promise<void> {
		const conv = this.convs.get(msg.conversationId);
		const reply = (models: import("./protocol.js").ImageModelInfo[], codemode: boolean, error?: string) => this.emit({ type: "image_models", reqId: msg.reqId, conversationId: msg.conversationId, models, codemode, ...(error ? { error } : {}) });
		if (!conv || conv.id !== this.activeId || conv.wiki) { reply([], false, "Conversation unavailable"); return; }
		const runtime = conv.runtime, session = conv.session;
		const mr = runtime.services.modelRuntime;
		try {
			const reloadRevision = sessionReloadRevision(session);
			await waitForSessionReload(session);
			await this.sources?.ready(mr);
			if (reloadRevision !== sessionReloadRevision(session)) {
				reply([], false, "Image catalog changed; reopen to refresh"); return;
			}
			const revision = this.imageCatalogRevision, sourceRevision = this.sources?.catalogRevision;
			const codemode = session.getActiveToolNames().includes("codemode");
			const available = await mr.getAvailableOfType("image");
			if (this.disposed || this.activeId !== conv.id || this.convs.get(conv.id) !== conv || conv.runtime !== runtime || conv.session !== session || revision !== this.imageCatalogRevision || sourceRevision !== this.sources?.catalogRevision || reloadRevision !== sessionReloadRevision(session)) {
				reply([], false, "Image catalog changed; reopen to refresh"); return;
			}
			reply(available.filter(m => this.sources?.visible(m.provider) ?? isSelectableProvider(m.provider)).map(m => ({ provider: m.provider, id: m.id, name: m.name })), codemode);
		} catch (error) { reply([], false, (error as Error).message); }
	}

	async listModels(): Promise<void> {
		try {
			const mr = this.runtime.services.modelRuntime;
			await this.sources?.ready(mr);
			const available = await mr.getAvailable();
			const models = available.filter(m => (this.sources?.visible(m.provider) ?? isSelectableProvider(m.provider)) && modelMatchesEndpoint(m, process.env.ANTHROPIC_BASE_URL ?? m.baseUrl)).map((m) => ({
				id: `${m.provider}/${m.id}`,
				origin: this.sources?.origin(m.provider),
				name: m.name,
				provider: m.provider,
				reasoning: m.reasoning,
				vision: m.input?.includes("image") ?? false,
			}));
			const accounts = await Promise.all([ ["openai", "ChatGPT"], ["kimi-coding", "Kimi"] ].map(async ([provider, name]) => {
				const enabled = this.sources?.selectable(provider) ?? true;
				try {
					const credentials = await mr.listCredentials();
					const auth = await mr.checkAuth(provider);
					return { provider, name, enabled, loggedIn: auth?.type === "oauth", replaceKey: credentials.some(c => c.providerId === provider && c.type === "api_key") };
				} catch { return { provider, name, enabled, loggedIn: false, replaceKey: false, error: "Account status unavailable" }; }
			}));
			this.emit({ type: "models", models, accounts });
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `获取模型列表失败：${(err as Error).message}`,
			});
			this.emit({ type: "models", models: [], accounts: [ ["openai", "ChatGPT"], ["kimi-coding", "Kimi"] ].map(([provider, name]) => ({ provider, name, enabled: false, loggedIn: false, replaceKey: false, error: "Model catalog unavailable" })) });
		}
	}

	// ---------------------------------------------------------------------------
	// Goal / review
	// ---------------------------------------------------------------------------

	/** Run a git diff (unstaged + staged) in a conversation's workspace, or
	 * "" when not a repo. */

	/** Switch to a specific model by "provider/id" (e.g. "anthropic/claude-sonnet-5"). */
	async setModel(modelId: string): Promise<void> {
		try {
			this.conv.tree?.assertWritable();
			const mr = this.runtime.services.modelRuntime;
			const slash = modelId.indexOf("/");
			if (slash <= 0 || slash === modelId.length - 1) {
				throw new Error(`无效的模型 ID：${modelId}`);
			}
			const provider = modelId.slice(0, slash);
			const id = modelId.slice(slash + 1);
			await this.sources?.ready(mr);
			if (this.sources && !this.sources.selectable(provider)) throw new Error("模型来源不可用，请选择其他模型");
			const model = mr.getModel(provider, id);
			if (!model) throw new Error(`模型不存在：${modelId}`);
			if (!modelMatchesEndpoint(model, process.env.ANTHROPIC_BASE_URL ?? model.baseUrl)) throw new Error("当前接口不支持该模型，请选择其他模型");
			await this.session.setModel(model);
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `切换模型失败：${(err as Error).message}`,
			});
		}
		this.flushSnapshot();
	}

	/** Set the thinking level for future turns. */
	setThinking(level: string): void {
		try {
			this.conv.tree?.assertWritable();
			this.session.setThinkingLevel(
				level as Parameters<AgentSession["setThinkingLevel"]>[0],
			);
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `切换思考强度失败：${(err as Error).message}`,
			});
		}
		this.flushSnapshot();
	}

	cycleThinking(): void {
		try {
			this.conv.tree?.assertWritable();
			this.session.cycleThinkingLevel();
		} catch (err) {
			this.emit({
				type: "notice",
				level: "error",
				text: `切换思考强度失败：${(err as Error).message}`,
			});
		}
		this.flushSnapshot();
	}

	/** Push the user command list (.pi/commands.json) to the client. */
	async listCommands(): Promise<void> {
		const cwd = this.cwd;
		const { commands, path, warning } = await loadCommands(cwd);
		if (warning) {
			this.emit({ type: "notice", level: "warning", text: warning });
		}
		this.emit({ type: "commands", commands, path, cwd });
	}

	/** Persist the user command list (.pi/commands.json). */
	async saveCommands(commands: CommandDef[]): Promise<void> {
		const cwd = this.cwd;
		const { path, error } = await saveCommandsFile(cwd, commands);
		if (error) {
			this.emit({ type: "notice", level: "error", text: error });
			return;
		}
		this.emit({ type: "commands", commands, path, cwd });
		this.emit({ type: "notice", level: "info", text: `命令已保存：${path}` });
	}

	async dispose(): Promise<void> {
		for (const conv of this.convs.values()) this.handoffControllers.get(conv)?.abort();
		this.sourceUnbind?.();
		this.sessionExports.dispose();

		ClientSession.liveClients.delete(this.clientId);
		this.disposed = true;
		this.handoffs.peers.delete(this.peerBlocksHandoff);
		this.handoffs.listeners.delete(this.handoffSettingsChanged);
		this.codeSearch.cancel();
		// Service shutdown is one of the few legitimate PTY release points.
		this.terminalRegistry.closeAll();
		if (this.snapshotTimer) {
			clearTimeout(this.snapshotTimer);
			this.snapshotTimer = null;
		}
		if (this.sessionsTimer) {
			clearTimeout(this.sessionsTimer);
			this.sessionsTimer = null;
		}
		if (this.widgetsTimer) {
			clearInterval(this.widgetsTimer);
			this.widgetsTimer = null;
		}
		if (this.stallTimer) {
			clearInterval(this.stallTimer);
			this.stallTimer = null;
		}
		this.files.unwatchDir();
		this.files.unwatchGit();
		this.providerAuth.cancel();
		for (const conv of this.convs.values()) { conv.runRecovery?.dispose(); conv.tree?.dispose(); conv.webUi.dispose(); }
		for (const conv of this.convs.values()) {

			conv.unsubscribe?.();
			conv.unsubscribe = undefined;
			try {
				await conv.runtime.dispose();
			} catch {
				// best effort
			}
		}
	}
}

export class AgentService {
		refreshThinkingSettings() {
		for (const client of this.clients.values()) {
			client.pushSettings();
			client.flushSnapshot();
		}
	}
	/** index.ts 注入：SDK 工具执行事件的插件转发钩子，attach 时拷贝到每个新会话。 */
	onToolEvent: ((ev: PluginToolEvent) => void) | undefined = undefined;
	/** index.ts 注入：读取插件当前注册的 AI 工具（attach 时拷贝到每个新会话）。 */

	/** index.ts 注入：读取插件当前注册的斜杠命令（attach 时拷贝到每个新会话）。 */

	private clients = new Map<string, ClientSession>();
	readonly wikiConversations = new WikiConversations({
		clients: this.clients,
		quiesced: () => this.quiesced,
		release: async clientId => {
			const client = this.clients.get(clientId);
			this.clients.delete(clientId);
			await client?.dispose();
		},
	});
	/** Quiesce (draining) state — the service refuses NEW work (prompts, forks,
	 *  session resumes, new clients) so a deploy/upgrade/backup can stop cleanly
	 *  once existing runs finish. Controlled via the local control socket:
	 *  `pi-harness server quiesce|unquiesce`. */
	private quiesced = false;
	private quiescedAt = 0;
	/** Attached browser sockets (reported by index.ts on open/close) — the
	 *  control socket reports real sockets, not cached client-session objects. */
	private socketCount = 0;
	private pending = new Map<string, Promise<ClientSession>>();
	private stateStore: ClientStateStore;
	private thinkingDurationStore: ThinkingDurationStore;
	/** Set by index.ts: called when /pi-harness:quit is invoked. */
	onQuit: (() => boolean) | undefined = undefined;
	/** 任意客户端成功切换工作区后触发（新绝对路径）。index.ts 接到
	 *  PluginManager.notifyCwd，让插件宿主的 host.cwd 实时跟随当前项目。 */
	onClientCwdChanged: ((cwd: string) => void) | undefined = undefined;

	readonly knowledgeWiki: WikiService;

	constructor(
		private cwd: string,
		stateFile: string,
		knowledgeWiki?: WikiService,
	) {
		this.knowledgeWiki = knowledgeWiki ?? new WikiService(join(dirname(stateFile), "wiki"));
		this.stateStore = new ClientStateStore(stateFile);
		this.thinkingDurationStore = new ThinkingDurationStore(join(dirname(stateFile), "thinking-durations.json"));
		const idleMs = clientIdleMsFromEnv(process.env.PI_WEB_CLIENT_IDLE_MINUTES);
		if (idleMs > 0) {
			this.evictTimer = setInterval(() => void this.evictIdleClients(idleMs), Math.min(5 * 60_000, idleMs));
			this.evictTimer.unref();
		}
	}

	private evictTimer: ReturnType<typeof setInterval> | null = null;

	/** Dispose sessions of clients that left (closed tabs). Persisted state survives; a
	 *  returning clientId simply gets a fresh session. Skipped while draining. */
	async evictIdleClients(idleMs: number, now = Date.now()): Promise<number> {
		if (this.quiesced) return 0;
		const evicted: ClientSession[] = [];
		for (const [id, cs] of [...this.clients]) {
			if (!cs.isEvictable(now, idleMs)) continue;
			this.clients.delete(id);
			evicted.push(cs);
		}
		await Promise.all(evicted.map((cs) => cs.dispose().catch(() => {})));
		return evicted.length;
	}


	/** Get or create the session for a client, racing attach calls safely. */
	/** True while the service is draining — new work is refused. */
	isQuiesced(): boolean {
		return this.quiesced;
	}

	/** Enter quiesce: stop admitting new work. Existing runs keep going. */
	quiesce(): void {
		this.quiesced = true;
		this.quiescedAt = Date.now();
	}

	/** Leave quiesce: admit new work again. */
	unquiesce(): void {
		this.quiesced = false;
		this.quiescedAt = 0;
	}

	/** Snapshot for the control socket / status command. */
	quiesceInfo(): { quiesced: boolean; quiescedSince?: number } {
		return this.quiesced
			? { quiesced: true, quiescedSince: this.quiescedAt }
			: { quiesced: false };
	}

	/** Aggregate across every client session: conversations with in-flight runs. */
	activeConversations(): number {
		let n = 0;
		for (const cs of this.clients.values()) n += cs.activeConversations();
		return n;
	}

	/** Aggregate across every client session: messages queued in the SDK. */
	pendingMessages(): number {
		let n = 0;
		for (const cs of this.clients.values()) n += cs.pendingMessages();
		return n;
	}

	/** index.ts calls this when a browser socket opens/closes. */
	noteSocketOpen(): void {
		this.socketCount += 1;
	}
	noteSocketClose(): void {
		this.socketCount = Math.max(0, this.socketCount - 1);
	}

	/** Full status for the control socket / `server status` command. */
	serviceStatus(): {
		pid: number;
		version: string;
		cwd: string;
		quiesced: boolean;
		quiescedSince?: number;
		connectedClients: number;
		clientSessions: number;
		activeConversations: number;
		pendingMessages: number;
	} {
		return {
			pid: process.pid,
			version: VERSION,
			cwd: this.cwd,
			...this.quiesceInfo(),
			connectedClients: this.socketCount,
			clientSessions: this.clients.size,
			activeConversations: this.activeConversations(),
			pendingMessages: this.pendingMessages(),
		};
	}

	/** Get or create the session for a client, racing attach calls safely. */
	async attach(
		clientId: string,
		send: (msg: ServerMessage) => void,
		wikiCwd?: string,
	): Promise<ClientSession> {
		let cs = this.clients.get(clientId);
		if (!cs) {
			const inflight = this.pending.get(clientId);
			if (inflight) {
				cs = await inflight;
			} else {
				// Restore this client's last-used workspace when it still exists;
				// Admission gate: while quiesced, only clients with an EXISTING
				// session may attach (they can watch their runs drain); brand-new
				// clients are refused — index.ts closes their socket (4403) and the
				// browser reconnect loop retries after admission reopens.
				if (this.quiesced) {
					throw new QuiesceRejectedError("新连接被拒绝，请等服务器恢复后重试");
				}
				// otherwise fall back to the server's configured default cwd.
				let cwd = wikiCwd ? resolve(wikiCwd) : this.cwd;
				if (wikiCwd && !statSync(cwd).isDirectory()) throw new Error("Invalid Wiki workspace");
				const saved = this.stateStore.get(clientId);
				if (!wikiCwd && saved.lastCwd && saved.lastCwd !== this.cwd) {
					try {
						if (statSync(saved.lastCwd).isDirectory()) cwd = saved.lastCwd;
					} catch {
						// gone (unmounted drive / deleted) — fall back to the default
					}
				}
				// Sessions use the SDK default per-project dir — no per-client dir.
				if (!isSessionDirectory(cwd)) throw new Error(`工作目录已失效：${cwd}。请用 pi-harness --cwd <有效目录> 重新启动服务，再从历史列表恢复会话。`);
				const creating = ClientSession.create(
					clientId,
					cwd,
					this.stateStore,
					this.thinkingDurationStore,
					!!wikiCwd,
					this.knowledgeWiki,
				).finally(() => {
					this.pending.delete(clientId);
				});
				this.pending.set(clientId, creating);
				cs = await creating;
				this.clients.set(clientId, cs);
				// Make sure the restored/default workspace appears in the project list.
				this.stateStore.remember(clientId, cwd);
				if (cwd !== this.cwd) {
					send({
						type: "notice",
						level: "info",
						text: `已恢复上次的工作目录：${cwd}`,
					});
				}
			}
		}
		// First attach after a restart: report runs that were interrupted when
		// the previous process shut down (consumed once, then cleared). Queue
		// BEFORE attachSink so the notice rides the initial pending-notice flush.
		cs.notifyInterrupted(this.stateStore.takeInterrupted(clientId));
		cs.attachSink(send);
		// Forward hooks (set once by index.ts) to every session.
		cs.onQuit = this.onQuit;
		cs.onToolEvent = this.onToolEvent;

		cs.isQuiesced = () => this.quiesced;
		// 插件宿主工作区跟随：初次接入也同步一次（恢复的 lastCwd 可能≠服务启动目录），
		// notifyCwd 幂等去重；此后 set_cwd 成功时由 cs.onCwdChanged 继续驱动。
		cs.onCwdChanged = (abs) => this.onClientCwdChanged?.(abs);
		this.onClientCwdChanged?.(cs.cwd);
		return cs;
	}

	/** 插件 AI 工具集合变化（注册/注销）时由 index.ts 触发：推送到所有客户端的全部会话。 */

	/** 插件斜杠命令集合变化时由 index.ts 触发：重推各客户端的命令目录。 */

	/** Remove a socket from a client's broadcast set (called on socket close). */
	detach(clientId: string, send: (msg: ServerMessage) => void): void {
		this.clients.get(clientId)?.detachSink(send);
	}

	get(clientId: string): ClientSession | undefined {
		return this.clients.get(clientId);
	}

	/** Per-client timing reports (PI_SNAPSHOT_TIMINGS); empty when nothing sampled.
	 *  Deliberately NOT merged across clients: percentiles of two workloads mixed
	 *  together answer no question, and a benchmark run has exactly one client. */
	snapshotTimings(): { clients: Record<string, TimingsReport> } {
		const clients: Record<string, TimingsReport> = {};
		for (const [clientId, cs] of this.clients) {
			const report = cs.timings.report();
			if (Object.keys(report.marks).length || Object.keys(report.counters).length) clients[clientId] = report;
		}
		return { clients };
	}

	executionTraces(): { clients: Record<string, Record<string, unknown>> } {
		const clients: Record<string, Record<string, unknown>> = {};
		for (const [clientId, cs] of this.clients) {
			const report = cs.executionTraces.report();
			if (report) clients[clientId] = report;
		}
		return { clients };
	}

	async disposeAll(): Promise<void> {
		if (this.evictTimer) clearInterval(this.evictTimer);
		this.evictTimer = null;
		// Record still-streaming conversations BEFORE tearing anything down, so
		// the next attach can tell the user what was lost (SIGTERM / update).
		for (const [clientId, cs] of [...this.clients]) {
			try {
				const running = cs.streamingSummaries();
				if (running.length > 0) {
					this.stateStore.saveInterrupted(
						clientId,
						running.map((r) => ({ ...r, at: Date.now() })),
					);
				}
			} catch {
				// best effort — never block shutdown on bookkeeping
			}
		}
		const all = [...this.clients.values()];
		this.clients.clear();
		await Promise.all(all.map((cs) => cs.dispose()));
	}
}
