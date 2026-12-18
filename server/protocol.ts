/**
 * Wire protocol between the browser client and the pi-harness server.
 * Pure JSON over WebSocket. The web frontend mirrors these types in
 * web/src/types.ts (kept in sync by hand — types only, no shared runtime code).
 */

// ---------------------------------------------------------------------------
// Serialized messages (server -> client snapshot)
// ---------------------------------------------------------------------------

export interface UiTextBlock {
	type: "text";
	text: string;
	truncated?: boolean;
}

export interface UiThinkingBlock {
	type: "thinking";
	thinking: string;
	/** Provider-authored display summary, distinct from general thinking text. */
	displaySummary?: string;
	/** OMP redactedThinking block (encrypted reasoning whose plaintext is unavailable). */
	redacted?: boolean;
	truncated?: boolean;
	segmentId?: string;
	ended?: boolean;
	/** Observed server duration; absent for older sessions without timing data. */
	durationMs?: number;
}

export interface UiToolCallBlock {
	/** Arguments are still being generated. Execution has its own lifecycle. */
	generating?: boolean;
	intent?: string;
	skill?: { name: string; path: string };
	type: "toolCall";
	id: string;
	name: string;
	argumentsText?: string;
	argumentsTruncated?: boolean;
}

export interface UiImageBlock {
	type: "image";
	dataUrl?: string;
	mimeType?: string;
}

export interface AudioReference {
	conversationId: string;
	messageId: string;
	id: string;
}

/** Native bytes stay with the active server-side message, never in a WebSocket snapshot. */
export interface UiAudioBlock {
	type: "audio";
	name: string;
	mimeType: string;
	size?: number;
	durationSeconds?: number;
	sampleRate?: number;
	unavailable?: "invalid" | "size" | "format";
	url?: string;
	audioRef?: AudioReference;
}

/** Live bash/python execution (`!` / eval transcript message). */
export interface UiBashBlock {
	fullOutputError?: string;
	type: "bash";
	excludeFromContext?: boolean;
	language?: "bash" | "python";
	command: string;
	output: string;
	exitCode?: number;
	cancelled?: boolean;
	truncated?: boolean;
}

/** Provider-executed server tool block (e.g. Anthropic native web_search). */
export interface UiServerToolBlock {
	type: "serverTool";
	name: string;
	preview?: string;
}

export type UiContentBlock =
	| UiTextBlock
	| UiThinkingBlock
	| UiToolCallBlock
	| UiImageBlock
	| UiAudioBlock
	| UiBashBlock
	| UiServerToolBlock
	| { type: string; [k: string]: unknown };

export interface UiNestedToolCall {
	skill?: { name: string; path: string };
	id: string;
	name: string;
	argumentsText?: string;
	argumentsBytes?: number;
	status: "ok" | "error" | "unfinished";
	durationMs?: number;
	error?: string;
}

export type TreeFilterMode = "default" | "no-tools" | "user-only" | "labeled-only" | "all";
export interface UiTreeSiblings {
	index: number;
	count: number;
	prevTarget?: string;
	nextTarget?: string;
}
export interface UiTreeNode {
	id: string;
	parentId: string | null;
	visibleParentId: string | null;
	depth: number;
	rootId: string;
	kind: "user" | "assistant" | "tool" | "compaction" | "branchSummary" | "custom" | "model" | "thinking" | "info" | "contextEdit" | "label";
	preview: string;
	timestamp: number;
	label?: string;
	onActivePath: boolean;
	isLeaf: boolean;
	childCount: number;
	toolName?: string;
	model?: string;
	stopReason?: "error" | "aborted";
	summaryFromId?: string;
}
export interface UiTreeState {
	revision: string;
	leafId: string | null;
	branchPoints: number;
	rootCount: number;
	filterMode: TreeFilterMode;
	skipSummaryPrompt: boolean;
	externallyModified: boolean;
	verifying: boolean;
	busy: boolean;
}
export type TreeRequest =
	| { type: "tree_get"; conversationId: string; reqId: string; filter?: TreeFilterMode; query?: string }
	| { type: "tree_content"; conversationId: string; reqId: string; entryId: string }
	| { type: "tree_preview"; conversationId: string; reqId: string; targetId: string }
	| { type: "tree_navigate"; conversationId: string; reqId: string; targetId: string; summary: "none" | "default" | "custom"; customInstructions?: string; replaceInstructions?: boolean; label?: string; abortRunning?: boolean }
	| { type: "tree_abort_summary"; conversationId: string; reqId: string }
	| { type: "tree_label"; conversationId: string; reqId: string; entryId: string; label: string | null }
	| { type: "session_clone"; conversationId: string; reqId: string }
	| { type: "session_fork"; conversationId: string; reqId: string; entryId: string; position: "before" | "at" }
	| { type: "session_reopen"; conversationId: string; reqId: string };
export type TreeResponse =
	| { type: "tree"; conversationId: string; reqId: string; revision: string; leafId: string | null; nodes: UiTreeNode[]; truncated: boolean }
	| { type: "tree_changed"; conversationId: string; revision: string; branchPoints: number }
	| { type: "tree_open"; conversationId: string; mode: "tree" | "fork" }
	| { type: "tree_content_result"; conversationId: string; reqId: string; entryId: string; content: string; toolCallId?: string }
	| { type: "tree_preview_result"; conversationId: string; reqId: string; entryCount?: number; commonAncestorId?: string | null }
	| { type: "tree_navigate_result"; conversationId: string; reqId: string; status: "ok" | "cancelled" | "aborted" | "busy" | "error"; editorText?: string; restoredQueue?: { steering: string[]; followUp: string[]; images?: { data: string; mimeType: string }[] }; error?: string };

/**
 * File operations the SDK appends to compaction/branch summaries for the model
 * (`<read-files>` / `<modified-files>` blocks). Parsed server-side so the
 * transcript can render rows instead of raw XML tags.
 */
export interface UiSummaryReadRef {
	/** Native toolResult entry, resolved on demand through tree_content. */
	entryId: string;
	toolCallId: string;
	argumentsText?: string;
	isError?: boolean;
}

export interface UiSummaryFiles {
	read: string[];
	modified: string[];
	/** Latest matching Read before the summary, keyed by the original summary path. */
	readRefs?: Record<string, UiSummaryReadRef>;
}

export type ThinkingSetting = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "persistent";
export interface ThinkingStatus { mode: "auto" | "level" | "adaptive" | "single" | "fixed"; level?: string }

export interface UiMessage {
	archived?: boolean;
	thinkingLevel?: string;
	questionText?: string;
	userAttachments?: { path: string; mode: "inline" | "lines" | "reference"; preview: string; nativeRef: { entryId: string; index: number } }[];
	entryId?: string;
	siblings?: UiTreeSiblings;
	label?: string;
	/** Stable-ish id for React keys: u-<ts>-<seq> / a-<ts>-<seq> / t-<toolCallId>. */
	id: string;
	role: string;
	content: UiContentBlock[];
	timestamp?: number;
	model?: string;
	provider?: string;
	stopReason?: string;
	/** Provider-reported usage for one assistant response. */
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
	errorMessage?: string;
	/** Present on toolResult messages; links to the assistant message's toolCall block. */
	toolCallId?: string;
	toolName?: string;
	/** OMP wall-clock completion, in milliseconds since epoch. */
	completedAt?: number;
	durationMs?: number;
	/** Only committed Todo snapshots. An empty list explicitly clears the plan. */
	todos?: OmpTodo[];
	agents?: OmpAgent[];
	jobs?: OmpJob[];
	toolOutputUrl?: string;
	isError?: boolean;
	nestedCalls?: { calls: UiNestedToolCall[]; complete: boolean };

	/** Extension-injected custom messages. */
	customType?: string;
	/** Extension-provided metadata (e.g. attachment file name/path). */
	details?: unknown;
	/** compactionSummary/branchSummary only: files the summary covers, removed from `content` text. */
	summaryFiles?: UiSummaryFiles;
}

/** Bounded, display-only projection of one filesystem outcome. */
export interface UiFileResult {
	/** An edit can return an unmodified path beside successful files. */
	unchanged?: true;
	path?: string;
	sourcePath?: string;
	op?: "create" | "update" | "delete" | "move";
	diff?: string;
	firstChangedLine?: number;
	diffTruncated?: boolean;
	isError?: boolean;
	errorText?: string;
}

export interface UiToolDetails extends UiFileResult {
	skipped?: boolean;
	perFileResults?: UiFileResult[];
	omitted?: number;
	touchesNoFiles?: boolean;
	proposal?: "pending" | "discarded" | "applied";
	exitCode?: number;
	cancelled?: boolean;
	timedOut?: boolean;
	matchCount?: number;
	truncated?: boolean;
	truncation?: { truncated: true };
	terminalId?: string;
	commandId?: string;
	lines?: number;
	durationMs?: number;
}

export interface OmpTodo {
	phase: string;
	text: string;
	status: string;
}
export interface OmpAgent {
	title?: string;
	id: string;
	name: string;
	status: string;
	task: string;
	parentToolCallId?: string;
	detached?: boolean;
	durationMs?: number;
}
export interface OmpJob {
	truncated?: boolean;
	outputUrl?: string;
	id: string;
	type: string;
	status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
	agentId?: string;
	label?: string;
	exitCode?: number;
	durationMs?: number;
}

export type ModelSourceId = "pi" | "claude" | "codex" | "opencode";
export interface ModelSourceStatus {
	pending?: boolean;
	missing?: string[];
	source: ModelSourceId;
	enabled: boolean;
	status: "ready" | "partial" | "missing" | "invalid" | "unreadable" | "incomplete" | "unsupported" | "disabled";
	failures?: number;
	failureReasons?: ModelSourceStatus["status"][];
	count: number;
	checkedAt: number;
}
export interface ModelOrigin { sources: ModelSourceId[]; mode: "synced" | "local" }

export interface UiModelInfo {
	origin?: ModelOrigin;
	id: string;
	name: string;
	provider: string;
	/** Whether the model accepts image input (SDK `input` includes "image"). */
	vision: boolean;
	audio?: boolean;
}


export type CacheWarmingMode = "off" | "streaming" | "idle";
export interface UiCacheWarming {
	mode: CacheWarmingMode;
	state: "inactive" | "scheduled" | "refreshing";
	reason?: string;
	nextWarmAt?: number;
	/** Included in native session total cost, never an additional charge. */
	cost: number;
}


export type SessionExportResult = { type: "session_export"; conversationId: string; sessionId: string; token: string; name: string; format: "html" | "jsonl" | "conversation" | "trace-chain" | "trace-chain-html" };

export interface RemoteNodeRequest {
	hostId: string;
	clientId: string;
	conversationId: string;
	sessionId: string;
	cwd: string;
	action: "state" | "associate";
	nodeId?: string;
}
export interface RemoteNodeState {
	nodes: { id: string; name: string; host: string; defaultDir?: string }[];
	nodeId?: string;
}
export type OmpUsageLimit =
	| { stage: "low_priority"; resetsAtSec: number; allowanceLeftPercent?: number }
	| { stage: "wrap_up"; extraUsage: boolean; resetsAtSec?: number };
export interface OmpModelPickerRow {
	provider: string;
	id: string;
	name: string;
	role?: string;
	roles?: { role: string; label: string; auto?: boolean }[];
	thinking?: string[];
	thinkingLevel?: string;
	overContext?: boolean;
	current?: boolean;
}
export interface OmpGoalInfo {
	id?: string;
	objective: string;
	status: string;
	tokensUsed?: number;
	tokenBudget?: number;
	timeUsedSeconds?: number;
}
export type OmpStreamSettings = {
	subagents: "events" | "progress" | "off";
	messageUpdates: "full" | "delta";
	omitted: string[];
};
export interface OmpSideTurn {
	question: string;
	answer: string;
	status: string;
	error?: string;
	inject?: string;
	createdAt?: number;
}
export interface OmpActivity {
	stream?: OmpStreamSettings;
	optionalEvents?: string[];
	agentEvents?: { id: string; at: number; name: string; detail?: string }[];
	questionCount?: number;
	events: { name: string; at: number }[];
	todos: OmpTodo[];
	jobs?: OmpJob[];
	agents: OmpAgent[];
	questions: (OmpSideTurn & { id: string; turnCount?: number; truncated?: boolean })[];
	pending: boolean;
	compacting: boolean;
	retrying: boolean;
	warming?: boolean;
	fallback?: string;
	goal?: OmpGoalInfo | null;
	advisorWaiting?: string[];
	ttsrRules?: string[];
}
export type OmpMode = "plan" | "precise" | "vibe" | "loop" | "goal";
export type OmpPlanChoice = "execute" | "compact" | "keep" | "refine" | "save";

export interface ExecutionModel { provider: string; modelId: string; thinkingLevel: string }
export interface PlanModel { provider: string; modelId: string; name: string; levels: string[] }
export interface QuestionForm {
	id: string;
	index: number;
	questions: { title: string; context?: string; multi?: boolean; options: string[]; selected: number[]; notes: Record<number, string>; other?: string }[];
	note?: number;
	custom?: boolean;
	draftNote?: string;
}

export interface OmpPlanReview {
	models?: PlanModel[];
	execution?: ExecutionModel;
	id: string;
	revision: number;
	title: string;
	text: string;
	editable: boolean;
	commentable: boolean;
	comments: { id: string; at?: number; quote: string; note: string }[];
	options: { id: OmpPlanChoice; label: string; disabled: boolean }[];
	tiers: { role: string; provider: string; model: string; thinkingLevel?: string }[];
	selectedTier?: string;
}

export interface OmpPanel {
	form?: QuestionForm;
	revision: number;
	title: string;
	text: string;
	/** Revision-scoped actions from OMP's native model preset selector. */
	presets?: { close: string; clear?: string };
	controls: { id: string; label: string; kind: "button" | "input" | "item" | "toggle"; selected?: boolean; value?: string; disabled?: boolean; guarded?: boolean }[];
}

export interface OmpInteractiveState {
	cold?: boolean;
	generation: string;
	phase: "opening" | "ready" | "returning";
	modes: Partial<Record<OmpMode, "active" | "paused">>;
	review?: OmpPlanReview;
	panel?: OmpPanel;
	status?: string;
	canReturn?: boolean;
	keepOpen?: boolean;
}

export type OmpInteraction =
	| { kind: "mode"; mode: OmpMode; action: "enter" | "exit" }
	| { kind: "review"; reviewId: string; revision: number; action: OmpPlanChoice | "cancel" | "edit" | "comment" | "uncomment" | "tier";
		text?: string; quote?: string; at?: number; commentId?: string; role?: string; execution?: ExecutionModel }
	| { kind: "control"; revision: number; id: string; value?: string }
	| { kind: "return" };

export interface PiRuntime {
	hostId?: string;
	wikiUsesChatModel?: boolean;
	version: string;
	profile: string;
	ready: boolean;
	runtimeId?: string;
	needsModel?: boolean;
	startupMs?: number;
	tui?: "opening" | "active";
	bashRunning?: boolean;
	readOnly?: boolean;
	conflict?: boolean;
	interrupted?: boolean;
	legacyData?: boolean;
	permissions?: { browserGlobal: boolean; desktop: boolean; version: string };
	tokensPerSecond?: number | null;
}

export interface UiState {
	runtime?: PiRuntime;
	activity?: OmpActivity;
	plan?: OmpInteractiveState;
	planParent?: string;
	omp?: { interactive?: OmpInteractiveState; continueShortcuts?: string[]; bashRunning?: boolean; needsModel?: boolean; wikiUsesChatModel?: boolean; startupMs?: number; activity?: OmpActivity; desktopAudio?: boolean; webRtcAudio?: boolean; version: string; profile: string; executable?: string; permissions?: { browserGlobal: boolean; desktop: boolean; version: string }; ready: boolean; tui?: "opening" | "active"; tokensPerSecond?: number | null; usageLimit?: OmpUsageLimit | null };
	/** In-flight native tools, also available to clients reconnecting mid-turn. */
	activeTools?: { toolCallId: string; toolName: string; startedAt: number }[];
	tree?: UiTreeState;
	runSettings?: {
		autoCompaction: boolean;
		autoRetry?: boolean;
		cacheWarming?: CacheWarmingMode;
		fastMode?: boolean;
		fastModeActive?: boolean;
		slowModeSupported?: boolean;
		slowMode?: boolean;
		steeringMode?: "all" | "one-at-a-time";
		followUpMode?: "all" | "one-at-a-time";
		interruptMode?: "immediate" | "wait";
	};
	clientId: string;
	cwd: string;
	/** Canonical workspace key backing the terminal panel (realpath of cwd).
	 *  Terminal messages route by this, so the client never derives it itself. */
	workspaceId: string;
	sessionId: string;
	sessionFile?: string;
	/** Id of the ACTIVE conversation (see `conversations` message). */
	conversationId: string;
	/** Command-driven workspace changes stored in this session's transcript. */
	cwdEvents: { cwd: string; timestamp: number }[];
	/** Monotonic snapshot revision — increments on every snapshot/snapshot_delta
	 *  emission. snapshot_delta.baseRev must equal the client's current rev;
	 *  a mismatch means the client missed an update and must get_state resync. */
	rev: number;
	messages: UiMessage[];
	/**
	 * Live partial assistant message while a run is streaming. The SDK keeps the
	 * in-progress message in agent.state.streamingMessage — it only enters
	 * `messages` once the turn finishes (message_end). Null when idle.
	 */
	streamingMessage: UiMessage | null;
	isStreaming: boolean;
	/** Initial detached Wiki session; never restores ordinary conversation history. */
	wiki?: boolean;
	model: UiModelInfo | null;
	routedModel?: UiModelInfo & { thinkingLevel?: string };
	thinkingLevel: string;
	thinkingStatus?: ThinkingStatus | null;
	/**
	 * Thinking levels the CURRENT model actually supports (SDK clamps any
	 * request outside this set). The UI must only offer these — selecting an
	 * unsupported level silently snaps to a nearby one, which reads as "cannot
	 * change the level". Empty/absent → fall back to the full list.
	 */
	availableThinkingLevels: string[];
	/** Queued prompt TEXTS per conversation. steering = 插队（当前回合结算后
	 *  立即注入），followUp = 排队（整个 run 结束后才发送）。UI renders them
	 *  as pending user bubbles in the real message list. */
	queue: { steering: string[]; followUp: string[] };
	errorMessage?: string;
	tools: string[];
	/** Monotonic snapshot sequence — clients can use it to drop stale snapshots. */
	version: number;
	/** Live session stats for the footer status bar. */
	stats: {
		cacheWarming?: UiCacheWarming;
		totalMessages: number;
		tokens: {
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			total: number;
		};
		cost: number;
		contextUsage: {
			tokens: number | null;
			contextWindow: number;
			percent: number | null;
		};
		/** Estimated allocation of the current context; providers report only totals. */
		contextParts?: { system: number; tools: number; conversation: number; attachments: number } | null;
	};
}

// ---------------------------------------------------------------------------
// Client -> Server
// ---------------------------------------------------------------------------

/** A user-defined command shown in the terminal command list (.pi/commands.json). */
export interface CommandDef {
	name: string;
	/** Shell command to run in the terminal. */
	command: string;
	/** Working directory; supports ${pwd} (= the agent's current workspace dir). */
	cwd?: string;
}

/** Metadata for a persistent PTY owned by one project workspace. */
export interface TerminalInfo {
	id: string;
	title: string;
	cwd: string;
	cols: number;
	rows: number;
	running: boolean;
	exitCode: number | null;
	/** Command that started this terminal, when it came from the command list. */
	command?: CommandDef;
}

/** A slash command available in the chat input (the web counterpart of the
 *  pi CLI's "/" command menu). Names carry no leading slash. */
export interface SlashSubcommand {
	name: string;
	description?: string;
	usage?: string;
	unavailable?: "terminal" | "multiplexer" | "private" | "review" | "inactive" | "settle" | "normal" | "audio";
}

export interface SlashCommandInfo {
	/** Invokable command name without the leading slash (e.g. "new",
	 *  "skill:review", "templatename"). Extension collisions with builtin
	 *  names are suffixed by the SDK ("new:2"), like the CLI. */
	name: string;
	description?: string;
	descriptionEn?: string;
	/** Argument placeholder shown in the picker (e.g. "<路径>", "[说明]"). */
	argumentHint?: string;
	argumentHintEn?: string;
	/** Aliases are searchable rows with the same canonical command and arguments. */
	canonical?: string;
	aliases?: string[];
	subcommands?: SlashSubcommand[];
	/** Missing on dynamically registered OMP commands, which use normal dispatch. */
	route?: "workbench" | "interactive" | "terminal";
	unavailable?: SlashSubcommand["unavailable"];
	nativeSource?: "custom" | "file" | "mcp_prompt";
	/** Where the command comes from: web-native builtin / SDK extension /
	 *  prompt template / skill / UI plugin（registerCommand）。 */
	source: "builtin" | "extension" | "prompt" | "skill" | "plugin";
}

/** Attachment spec shared by "prompt" and "edit_message" client messages:
 *  workspace-path attachments (inline/reference/lines), raw pasted/dropped
 *  images (imageData) and raw uploaded files (fileData). */
export interface PromptAttachment {
	audioRef?: AudioReference;
	nativeRef?: { entryId: string; index: number };
	editorSnapshot?: {
		cwd: string; text: string; dirty: boolean; version?: string;
		/** User-selected text only, with inclusive 1-based source line numbers. */
		excerpt?: { startLine: number; endLine: number };
	};
	path: string;
	mode?: "inline" | "reference" | "lines";
	/** 1-based inclusive line range (mode "lines" only). */
	lines?: { start: number; end: number };
	/**
	 * Raw image data (base64, no data: prefix) for images pasted, dropped or
	 * uploaded directly in the browser — no workspace path involved. When
	 * present the server sends it to the model as image content and ignores
	 * path/mode.
	 */
	imageData?: string;
	/**
	 * Raw uploaded file bytes (base64, no data: prefix) for files dropped/
	 * uploaded directly in the browser — no workspace path involved. The
	 * server persists them under the data dir and attaches as a path
	 * reference (or inlines small text files).
	 */
	fileData?: string;
	/**
	 * Absolute path of a previously-UPLOADED file (fileData) that was
	 * persisted under the data dir's uploads/ folder. When the browser
	 * restores an uploaded file while editing & re-asking a question it
	 * re-sends the server-generated upload path instead of the original
	 * base64 — the server re-reads the bytes from disk (no base64
	 * round-trip / snapshot bloat). Mutually exclusive with imageData /
	 * fileData / path.
	 */
	uploadPath?: string;
	mimeType?: string;
	/** Display name for the attachment card (filename, or "粘贴图片.png"). */
	name?: string;
	/** Decoded byte size, for the card's size hint. */
	size?: number;
}

export type PromptResult = { type: "prompt_result"; requestId: string; ok: boolean; conversationId?: string; sessionId?: string; commandExecuted?: boolean; attachmentsConsumed?: boolean; receipt?: "processing" | "accepted" | "rejected" | "unknown" | "missing" | "expired" | "conflict" };

export interface UiAskQuestion {
	id: string;
	question: string;
	header?: string;
	options: { label: string; description?: string; preview?: string }[];
	multi?: boolean;
	recommended?: number;
}
export interface UiAskAnswer {
	id: string;
	selectedOptions: string[];
	customInput?: string;
}

export interface OmpFormField {
	name: string;
	label: string;
	kind: "text" | "number" | "textarea" | "password" | "email" | "url" | "choice" | "hidden";
	value?: string;
	required?: boolean;
	min?: number;
	max?: number;
	maxLength?: number;
	minLength?: number;
	pattern?: string;
	multiple?: boolean;
	other?: boolean;
	options?: { value: string; label: string; selected: boolean; disabled: boolean }[];
}
export interface OmpForm { context: string[]; fields: OmpFormField[] }
export type OmpFormData = Record<string, string | number | string[]>;

export type ClientMessage =
	| { type: "provider_auth_response"; requestId: string; promptId: string; value: string }
	| { type: "provider_auth_cancel"; requestId: string }
	| PlaygroundChatRequest
	| { type: "clear_queue"; conversationId: string }
	| { type: "recall_queue"; conversationId: string; requestId: string }
	| { type: "queue_recall_ack"; conversationId: string; requestId: string }
	| { type: "remove_queued_message"; conversationId: string; message: string; queue: "steering" | "followUp" }
	| { type: "promote_queued_message"; conversationId: string; message: string }
	| { type: "abort_and_deliver_queue"; conversationId: string }
	| TreeRequest
	| { type: "node_request"; requestId: string; action: string; nodeId?: string; terminalId?: string; conversationId?: string; payload?: Record<string, unknown> }
	| { type: "hello"; clientId: string; protocolVersion?: number; wikiWindow?: true; wikiCwd?: string }
	| { type: "prepare_wiki"; conversationId: string; wikiClientId: string }
	/** Re-request the slash-command catalog (also pushed on attach / cwd change). */
	| { type: "get_commands" }
	| { type: "omp_recheck" }
	| { type: "omp_stream_settings"; conversationId: string; settings: OmpStreamSettings }
	| { type: "omp_activity"; conversationId: string; action: "refresh" | "btw_history" | "steer" | "cancel" | "transcript" | "btw" | "btw_cancel" | "compact" | "abort_retry" | "clear_context" | "handoff" | "abort_bash"; id?: string; text?: string; inject?: boolean; before?: number; requestId?: string }
	| { type: "omp_goal"; conversationId: string; op: "get" | "create" | "resume" | "pause" | "drop"; objective?: string; tokenBudget?: number }
	| { type: "job_cancel"; conversationId: string; id: string }
	| { type: "omp_set_todos"; conversationId: string; phases: { name: string; tasks: { content: string; status: "pending" | "in_progress" | "completed" | "abandoned" }[] }[] }
	| { type: "omp_model_picker"; conversationId: string; requestId: string; query?: string; limit?: number }
	| { type: "omp_last_assistant"; conversationId: string; requestId: string; target?: "code" | "cmd" | "link" | "local" }
	| { type: "omp_session_preview"; conversationId: string; requestId: string; kind: "local" | "link"; name?: string }
	| { type: "omp_prediction"; conversationId: string; requestId: string; text: string; cursor: number; feedback?: { accepted: boolean; suggestion: string } }
	| { type: "omp_audio"; conversationId: string; action: "dictation_start" | "dictation_stop" | "live_start" | "live_stop" | "live_connect" | "live_mute"; captureId: string; sdpOffer?: string; voice?: string; instructions?: string; muted?: boolean }
	| { type: "omp_permission"; conversationId: string; key: "browserGlobal" | "desktop"; enabled: boolean; version: string }
	| { type: "omp_model_catalog"; conversationId: string; requestId: string }
	| { type: "omp_test_model"; conversationId: string; requestId: string; provider: string; modelId: string;
		/** Omit for a saved model. Credentials are resolved on the host. */
		connection?: OmpModelEndpoint & { apiKey?: string } }
	| ({
		type: "omp_configure_model"; profile?: "all" | "chat" | "wiki" | "ssh" | "playground"; conversationId: string;
		provider: string; apiKey?: string;
	} & OmpModelEndpoint & ({ modelId: string; modelIds?: never } | { modelIds: string[]; modelId?: never }))
	| { type: "plan_history"; conversationId: string; requestId: string }
	| { type: "omp_interaction"; conversationId: string; requestId: string; generation?: string; action: OmpInteraction }
	| { type: "omp_tui"; conversationId: string; generation?: string; action: "open" | "input" | "resize" | "close" | "replay"; data?: string; cols?: number; rows?: number }
	| { type: "query_prompt_receipt"; requestId: string }
	| {
			type: "prompt";
			/** Explicit native operator action, scoped to a target and a durable request ID. */
			operation?: "resume" | "abort_and_prompt" | "bash";
			excludeFromContext?: boolean;
			wikiProject?: { workspaceId: string; path: string };
			target?: { cwd: string; conversationId: string; sessionId: string };
			requestId?: string;
			text: string;
			/**
			 * While the agent is streaming: queue this prompt and deliver it after
			 * the WHOLE run finishes (followUp) instead of steering (injecting it
			 * right after the current turn settles, skipping remaining tool calls).
			 * The 补充 (supplement) button sends queue=true; plain Enter keeps the
			 * steer semantic.
			 */
			queue?: boolean;
			attachments?: PromptAttachment[];
	  }
	// -- terminal ------------------------------------------------------------
	| {
			type: "terminal_create";
			terminalId: string;
			cwd: string;
			cols: number;
			rows: number;
			/** Target workspace (canonical project root). Optional because the
			 *  active workspace is the default; the server never trusts the value
			 *  blindly — it must normalize to a workspace it already knows. */
			workspaceId?: string;
	  }
	// Terminals belong to a WORKSPACE, not to a conversation: deleting a chat
	// must never kill a shell the user is still using. Every message below is
	// routed by `workspaceId` (+ `terminalId`, unique within that workspace).
	| { type: "terminal_input"; terminalId: string; data: string; workspaceId?: string }
	| { type: "terminal_replay"; terminalId: string; workspaceId?: string }
	| { type: "terminal_resize"; terminalId: string; cols: number; rows: number; workspaceId?: string }
	| { type: "terminal_kill"; terminalId: string; workspaceId?: string }
	/** Rename a tab (live or exited). The server keeps the name and re-pushes
	 *  terminal_list, so every attached client sees the same tab label. */
	| { type: "terminal_rename"; terminalId: string; title: string; workspaceId?: string }
	// Runs a command in a new shell; if the terminal already exists it is
	// RESTARTED in place (current process killed, fresh shell runs it again).
	| {
			type: "run_command";
			terminalId: string;
			command: CommandDef;
			cols: number;
			rows: number;
			workspaceId?: string;
	  }
	// -- command list (.pi/commands.json) ------------------------------------
	| { type: "list_commands" }
	| { type: "save_commands"; commands: CommandDef[] }
	| { type: "abort" }
	/** Global-search recursive filename match across the active workspace.
	 *  Server-side bounded walk; reqId echoes back in search_files_result. */
	| { type: "search_files"; reqId: number; query: string }
	/** Code search (ripgrep) in the active workspace. A newer reqId cancels the
	 *  running search; results stream back as search_content_result batches. */
	| { type: "search_content"; reqId: number; query: string; caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean; include?: string[] }
	// -- source-control panel (read-only git queries, server-side execFile) --
	/** SCM refresh payload: status + branches + numstat (history loads
	 *  lazily via scm_history so big repos don't pay for it every refresh). */
	| { type: "scm_status"; reqId: number }
	| { type: "scm_diff"; reqId: number; scope: "branch" | "work"; base?: string }
	/** Lightweight footer query: no worktree status/diff scan. */
	| { type: "get_git_branch" }
	/** Commit graph for the history tab (lazy-loaded). */
	| { type: "scm_history"; reqId: number }
	/** Staged + worktree diffs, or bounded content for an untracked file. */
	| { type: "scm_filediff"; reqId: number; path: string }
	/** Full patch of one commit. */
	| { type: "scm_commit"; reqId: number; hash: string }
	| { type: "new_chat" }
	/** Re-ask on an in-file branch by default; newSession overrides the saved UI preference. */
	| {
			type: "edit_message";
			conversationId?: string;
			entryId?: string;
			newSession?: boolean;
			messageId: string;
			text: string;
			/**
			 * Attachments to send along with the re-asked question. The editor
			 * pre-fills it with the original message's attachments (images →
			 * imageData, uploaded files → uploadPath, workspace paths →
			 * path+mode; fork drops the persisted attachment asides — they live
			 * on the old branch, past the fork point) and accepts newly
			 * pasted/dropped images and files.
			 */
			attachments?: PromptAttachment[];
	  }
	| { type: "cycle_model"; conversationId: string }
	| { type: "cycle_thinking"; conversationId: string }
	| { type: "get_state" }
	| { type: "list_sessions" }
	| { type: "switch_session"; path: string }
	| { type: "switch_conversation"; id: string }
	| { type: "list_projects" }
	| { type: "list_project_workspaces" }
	| { type: "project_workspace_action"; requestId: string; revision: number; action: ProjectWorkspaceAction }
	| { type: "list_files"; path?: string }
	/** Confirm conversation file candidates against the current workspace. */
	| { type: "check_conversation_files"; cwd: string; reqId: number; paths: string[] }
	/** Read a workspace file for the preview panel (size-capped, binary-safe). */
	| { type: "read_file"; path: string; requestId?: string; cwd?: string; evidenceId?: string; conversationId?: string; line?: number }
	/** Save text edited in the file preview panel. */
	| { type: "write_file"; path: string; text: string; requestId?: string; cwd?: string; expectedVersion?: string; force?: boolean }
	| { type: "list_models" }

	| { type: "set_model"; conversationId?: string; modelId: string; role?: string; thinkingLevel?: string }
	| { type: "set_thinking"; conversationId?: string; level: string }
	| { type: "set_cwd"; path: string; requestId?: string; source?: "ui" }
	| { type: "complete_path"; path: string }
	| { type: "set_run_settings"; conversationId: string; autoCompaction?: boolean; autoRetry?: boolean; fastMode?: boolean; slowMode?: boolean; steeringMode?: "all" | "one-at-a-time"; followUpMode?: "all" | "one-at-a-time"; interruptMode?: "immediate" | "wait" }
	| { type: "set_cache_warming"; conversationId?: string; mode: CacheWarmingMode }
	| { type: "get_cache_warming"; conversationId: string }
	| { type: "dialog_response"; conversationId: string; id: string; value: string | boolean | UiAskAnswer[] | OmpFormData | null }
	// -- self-update ----------------------------------------------------------
	/** Check the npm registry for a newer pi-harness version. */
	| { type: "check_update" }
	| { type: "login_provider"; conversationId: string; provider: string }
	| { type: "list_logout_accounts"; conversationId: string; requestId: string; provider: string }
	| { type: "logout_provider"; conversationId: string; requestId: string; provider: string; credentialId: number }
	// -- display preferences and native resource views ------------
	/** Request the current settings state (also pushed automatically on attach). */
	| { type: "get_settings" }
	/** Apply a partial settings update: main-session prompt/toggles or isolated
	 *  reviewer prompt/skill toggles. Each change is persisted per client; main
	 *  session changes reload the runtime, while review changes affect the next review. */
	| {
			type: "set_settings";
			editResendNewSession?: boolean;

			/** Installed UI plugins hidden in the settings panel (UI-only toggle,
			 *  never triggers a runtime reload). */
			disabledPlugins?: string[];

			/** 思考文本是否换行（默认开）。纯 UI 偏好，不需要 reload runtime。 */
			thinkingWrap?: boolean;
			/** 工具调用是否默认展开（默认开）。纯 UI 偏好，不需要 reload runtime。 */
			toolsWrap?: boolean;

	  }
	// -- plugins (<dataDir>/plugins) -----------------------------------------
	/** App-level message from a plugin's client bundle to its server side.
	 *  Routed by pluginId; unknown/failed plugins are silently ignored. */
	| { type: "plugin_message"; pluginId: string; payload: unknown }
	/** Re-scan the plugin directory: deactivate removed entries, activate new
	 *  ones, bump the epoch and re-push the catalog. Same spirit as
	 *  extensions_reload but for pi-harness's own UI plugins. */
	| { type: "plugins_reload" }

	/** Save a UI plugin's declarative settings (manifest "settings" schema).
	 *  The host validates against the schema, persists to storage.json and
	 *  notifies the plugin (host.onSettingsChanged). */
	| { type: "plugin_settings"; pluginId: string; values: Record<string, unknown> }
	/** Replace the current settings with the named preset and apply it. */

	/** Remove the named preset. */

	/** Drop one workspace from this client's recent-project list (UI state
	 *  only — nothing on disk is touched). */
	| { type: "remove_project"; path: string }
	/** Permanently delete a persisted session transcript file (history list). */
	| { type: "delete_session"; path: string }
	/** Set a persisted session's display name (history list ✎). Stored as a
	 *  `session_info` entry inside the transcript; an empty name clears it and
	 *  the list falls back to the first user message. */
	| { type: "rename_session"; path: string; name: string }
	/** List the SUBDIRECTORIES of `path` for the workspace picker. Distinct
	 *  from `list_files`, which is deliberately confined to the current
	 *  workspace — picking a *new* workspace has to look outside it. Omit
	 *  `path` to start at the user's home directory. */
	| { type: "browse_dirs"; path?: string };

// ---------------------------------------------------------------------------
// Server -> Client
// ---------------------------------------------------------------------------

export interface SessionSummary {
	branchPoints?: number;
	parentSessionPath?: string;
	path: string;
	name?: string;
	firstMessage: string;
	messageCount: number;
	modified: number;
	/** When the session was created (ms epoch) — drives the fixed list order,
	 *  newest first; the position never changes afterwards. */
	created: number;
	/** Where the session lives: this UI's per-client dir, or the pi CLI/TUI dir. */
	source?: "web" | "tui";
}

/** Persistent project groups; selecting one never changes the Agent cwd. */
export interface ProjectWorkspace {
	/** Display aliases within this group; paths remain the project identity. */
	projectNames?: Record<string, string>;
	id: string;
	name: string;
	paths: string[];
}
export interface ProjectWorkspaceCatalog {
	revision: number;
	workspaces: ProjectWorkspace[];
}
export type ProjectWorkspaceAction =
	| { kind: "create"; name: string }
	| { kind: "rename"; id: string; name: string }
	| { kind: "rename_project"; id: string; path: string; name: string }
	| { kind: "delete"; id: string }
	| { kind: "add" | "remove"; id: string; path: string };

/**
 * A workspace directory this client has opened before (persisted per client in
 * <dataDir>/client-state.json, merged with cwds found in the session store).
 */
export interface ProjectSummary {
	/** Absolute path of the workspace directory. */
	path: string;
	/** When the project first entered the list (ms epoch) — drives the fixed
	 *  order, newest first; the position never changes afterwards. */
	firstAdded: number;
	/** Last time this workspace was used (ms epoch) — informational only. */
	lastUsed: number;
	/** Most recently modified conversation in this project, when available. */
	lastConversationAt?: number;
	/** Number of persisted conversations in this workspace. */
	conversationCount?: number;
}

/** One directory listing for the workspace picker (see `browse_dirs`).
 *  Names only, directories only — never file contents. */
export type DirBrowse = {
	/** Absolute path that was listed. */
	path: string;
	/** Absolute parent path, or null at the filesystem root. */
	parent: string | null;
	/** Subdirectory names (not full paths), sorted. */
	dirs: string[];
	/** Listing hit the entry cap and was cut short. */
	truncated: boolean;
	/** Windows only: available drive roots ("C:\\", "D:\\", …).
	 *
	 *  Windows has no single filesystem root — walking up from C:\Users\me
	 *  stops dead at C:\, and D:\ is not reachable from it at all (POSIX
	 *  always bottoms out at "/", which contains everything). Without this
	 *  the picker can never leave the boot drive. Absent on POSIX. */
	drives?: string[];
};

/** A code-search hit; ranges are [start, end) UTF-16 offsets into text for highlighting. */
export interface ContentSearchMatch {
	/** Workspace-relative path ("/"-separated). */
	path: string;
	line: number;
	column: number;
	text: string;
	ranges: [number, number][];
}
/** One filename match from the bounded workspace search. */
export interface FileSearchResult {
	/** Workspace-relative path ("/"-separated). */
	path: string;
	name: string;
	type: "file" | "dir";
}
/** Read-only SQLite HTTP preview; shared by server and sidebar. */
export interface SqliteCell {
	kind: "null" | "blob" | "number" | "text";
	value: string;
	truncated?: boolean;
}
export interface SqlitePreviewData {
	queryError?: string;
	tables: { name: string; type: "table" | "view" }[];
	tablesTruncated: boolean;
	table: string | null;
	schema: string;
	columns: { name: string; type: string; primaryKey: number }[];
	columnsTruncated: boolean;
	rows: SqliteCell[][];
	offset: number;
	pageSize: number;
	hasMore: boolean;
}
export interface SqlitePreviewResponse {
	requestId: string;
	cwd: string;
	path: string;
	data?: SqlitePreviewData;
	error?: string;
}

/** Original source and complete line range of a server-issued Knowledge citation. */
export interface FileEvidenceView {
	id: string;
	requestId: string;
	conversationId: string;
	sourceId: string;
	sourceName: string;
	sourceKind: "repository" | "knowledge";
	path: string;
	startLine: number;
	endLine: number;
	fingerprint: string;
	revision?: string;
	workingTree: "clean" | "modified" | "untracked" | "unknown";
}

export interface FileEntry {
	name: string;
	/** Path relative to the workspace root ('' for the root itself). */
	path: string;
	type: "file" | "dir";
	/**
	 * Preview category (files only; undefined for dirs). Unknown files are
	 * sniffed on read; SQLite files use the read-only database viewer.
	 */
	kind?: "image" | "video" | "text" | "sqlite" | "none";
}

// -- source-control panel (wire shapes shared by scm_data) -------------------

export interface ScmFileEntry {
	/** Repo-relative path. */
	path: string;
	/** porcelain index (staged) status letter. */
	x: string;
	/** porcelain worktree status letter. */
	y: string;
}

export interface ScmBranchEntry {
	name: string;
	current: boolean;
	/** Remote name for remote-tracking refs ("origin/main" → "origin"). */
	remote?: string | boolean;
}

export interface ScmCommitEntry {
	hash: string;
	shortHash: string;
	author: string;
	date: string;
	subject: string;
	decorations: string;
	/** The graph prefix emitted by `git log --graph` (for example `| * `). */
	graph: string;
}

export interface ModelInfo {
	origin?: ModelOrigin;
	id: string;
	name: string;
	provider: string;
	reasoning: boolean;
	/** Whether the model accepts image input (SDK `input` includes "image"). */
	vision: boolean;
	audio?: boolean;
}

export interface OmpModelEndpoint {
	api: "openai-completions" | "openai-responses" | "anthropic-messages";
	baseUrl: string;
}

/** Allowlisted display fields only. No login, headers or key material. */
export interface OmpConfiguredProvider extends OmpModelEndpoint {
	provider: string;
	modelIds: string[];
}

export type OmpModelTestStatus = "ok" | "invalid" | "credentials" | "auth" | "missing" | "limited" | "http"
	| "network" | "timeout" | "response" | "busy";

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Custom model configuration (agentDir/models.json) — browser-editable shape
// ---------------------------------------------------------------------------

/** Safe editable compatibility fields. null removes an override; omission preserves it. */
export interface UiModelCompat {
	supportsMessageThreads?: boolean | null;
	promptCacheKeyMode?: "auto" | "enabled" | "disabled" | null;
	requiresNonNullAssistantContent?: boolean | null;
	requiresToolsWithToolHistory?: boolean | null;
}

/** One model definition inside a custom provider. */
export interface UiModelConfigEntry {
	id: string;
	name?: string;
	reasoning?: boolean;
	input?: string[];
	contextWindow?: number;
	maxTokens?: number;
	compat?: UiModelCompat;
}

/** A custom provider block in models.json (providers.<id>). */
export interface UiProviderConfig {
	compat?: UiModelCompat;
	origin?: ModelOrigin;
	/** Typed image/classifier entries are retained server-side by the chat editor. */
	nonChatModelCount?: number;
	providerId: string;
	name?: string;
	/** api type: openai-completions / openai-responses / anthropic-messages / google-generative-ai. */
	api?: string;
	baseUrl?: string;
	apiKey?: string;
	authHeader?: boolean;
	/** headers are NOT returned to the browser — they can contain Authorization
	 *  / API-key values; saveModelConfig preserves them server-side. */
	models: UiModelConfigEntry[];
}

// ---------------------------------------------------------------------------
// Plugins (optional UI components dropped into <dataDir>/plugins/<id>/)
// ---------------------------------------------------------------------------

/** One installed pi-harness plugin (see server/plugins.ts). A plugin is a
 *  directory under <dataDir>/plugins/<id>/ with a manifest.json and optional
 *  server entry (index.mjs) + client view bundle (client/entry.mjs). Not
 *  bundled with the app — users install by dropping the directory in and
 *  restarting (or reconnecting: the list is re-scanned on every attach). */

/** 一个声明式设置字段（manifest "settings" 数组里的元素）。 */
export interface UiPluginSettingField {
	/** 字段 key（storage.json settings 对象里的键；同一插件内唯一）。 */
	key: string;
	/** 控件类型：文本 / 密码 / 数字 / 开关 / 下拉。 */
	type: "text" | "password" | "number" | "boolean" | "select";
	/** 表单里的显示名。 */
	label: string;
	/** 未保存过时的默认值。 */
	default?: string | number | boolean;
	/** number 用：范围。 */
	min?: number;
	max?: number;
	/** select 用：候选值。 */
	options?: string[];
	/** 帮助文案（悬浮提示/小字）。 */
	hint?: string;
}

export interface UiPluginInfo {
	/** Directory name; must match ^[A-Za-z0-9_-]+$ (path-safety). */
	id: string;
	/** Display label from manifest.json (shown as the view tab). */
	name: string;
	version?: string;
	description?: string;
	/** A client/entry.mjs exists → the frontend should load its view bundle. */
	hasClient: boolean;
	/** Optional emoji/single-char icon from manifest.json — shown instead of
	 *  the generic puzzle glyph on the view tab. */
	icon?: string;
	/** The plugin failed to activate (bad entry / thrown error) — UI shows it
	 *  greyed out instead of a dead tab. */
	error?: string;
	/** Declared capabilities from manifest.json (e.g. "fs", "net", "tools") —
	 *  informational for now: surfaced in the settings panel so users can see
	 *  what a plugin claims to touch before trusting it. */
	permissions?: string[];
	/** Declarative settings schema from manifest.json "settings" — rendered as a
	 *  form in the main ⚙ panel (type/label/default/min/max/options). */
	settingsSchema?: UiPluginSettingField[];
	/** Current stored values (storage.json "settings" key, defaults applied). */
	settingsValues?: Record<string, unknown>;
	/** Install source recorded by `pi-harness install` (<dir>/.pi-source.json):
	 *  the original spec the user typed (owner/repo, URL or local path). The
	 *  settings panel offers an Update button only when this exists. */
	source?: string;
}

/** One of pi's built-in providers, with whether auth is configured. */
export interface ProviderAuthState {
	requestId: string;
	provider: string;
	phase: "pending" | "success" | "cancelled" | "error";
	url?: string;
	code?: string;
	openBrowserOnConfirm?: boolean;
	copyCodeOnConfirm?: boolean;
	message?: string;
	prompt?: { id: string; kind: "text" | "secret" | "select" | "manual_code"; message: string; placeholder?: string; options?: { id: string; label: string }[] };
}

export interface ProviderStatus {
	id: string;
	name: string;
	configured: boolean;
	oauth?: boolean;
	/** Where auth came from: stored / runtime / environment / models_json_key … */
	source?: string;
}
/** One RUNNING conversation of the current project (each runs its own session
 *  in parallel). The list is per project and only contains conversations that
 *  were displaced to the background while still streaming; background-finish
 *  keeps them listed, opening-and-leaving-without-continuing removes them. */
export interface ConversationSummary {
	branchPoints?: number;
	parentSessionPath?: string;
	id: string;
	createdAt?: number;
	/** Display title: first user prompt (truncated) or the default. */
	title: string;
	cwd: string;
	messageCount: number;
	isStreaming: boolean;
	/** Absolute path of this conversation's transcript, when it has one.
	 *
	 *  The join key between this list and the persisted-session list: the two
	 *  are keyed differently (runtime id vs. file path), so without it the UI
	 *  cannot tell that a running conversation and a history entry are the
	 *  same conversation — and `list_sessions` does not filter open ones out,
	 *  so it lists both. Absent for a conversation with no session file yet. */
	sessionFile?: string;
}

// ---------------------------------------------------------------------------
// Settings (system prompt / skills / extensions / presets)
// ---------------------------------------------------------------------------

/** One loaded skill, with whether it is currently enabled. Disabled skills are
 *  excluded from the system prompt and from the /skill: command catalog. */
/** Native discovery and versioned skill filters for the settings page. */
export interface ScmWorktree {
	path: string; branch?: string; current: boolean; bare?: boolean; detached?: boolean; locked?: string; prunable?: string;
}

export interface ScmOperationRequest { clientId: string; cwd: string; conversationId: string; action: "switch" | "push" | "pull"; branch?: string; }
export interface ScmOperationResult { cwd: string; conversationId: string; text?: string; error?: string; }

/** Full settings state pushed to the browser (settings_state). */
export interface UiSettingsState {
	thinkingMode?: ThinkingSetting;
	editResendNewSession?: boolean;
	thinkingWrap: boolean;
	toolsWrap: boolean;
	disabledPlugins: string[];
	effectiveSystemPrompt: string;
}

export type ServerMessage =
	| { type: "worker_capacity"; limit: number; busy: { sessionId: string; entryType: string }[] }
	| { type: "provider_auth"; state: ProviderAuthState | null }
	| { type: "omp_activity_open"; conversationId: string; section?: "questions" | "agents" | "goal" | "session" }
	| { type: "omp_subagent_transcript"; conversationId: string; unavailable?: boolean; subagentId: string; requestId?: string; before?: number; messages: UiMessage[] }
	| { type: "omp_btw_history"; conversationId: string; requestId?: string; before?: string; records: { id: string; turns: OmpSideTurn[] }[] }
	| { type: "omp_last_assistant_result"; conversationId: string; requestId: string; text?: string }
	| { type: "omp_session_preview_result"; conversationId: string; requestId: string; files?: string[]; name?: string; text?: string; link?: string; unavailable?: boolean }
	| { type: "omp_prediction_result"; conversationId: string; requestId: string; suffix: string }
	| { type: "omp_audio_event"; conversationId: string; captureId: string; event: string; text: string; phase?: string; error?: string; role?: string; turn?: number; final?: boolean; inputLevel?: number; outputLevel?: number; sdpAnswer?: string; voice?: string; muted?: boolean }
	| { type: "plan_history_result"; conversationId: string; requestId: string; messages?: UiMessage[]; error?: string }
	| { type: "omp_interaction_result"; conversationId: string; requestId: string; ok: boolean; error?: string }
	| { type: "omp_tui_output"; conversationId: string; data: string; reset?: boolean }
	| { type: "logout_accounts"; conversationId: string; requestId: string; error?: string; provider: string; accounts: { credentialId: number; provider: string; label: string; detail?: string; type: "api_key" | "oauth"; active: boolean }[] }
	| { type: "omp_model_picker_result"; conversationId: string; error?: string; requestId: string; recent: number; total: number; rows: OmpModelPickerRow[] }
	| { type: "omp_model_catalog_result"; conversationId: string; requestId: string; providers: OmpConfiguredProvider[]; unavailable?: boolean }
	| { type: "omp_test_model_result"; conversationId: string; requestId: string; status: OmpModelTestStatus; httpStatus?: number; elapsedMs: number }

	| PlaygroundChatEvent
	| SessionExportResult
	| { type: "queue_recalled"; conversationId: string; requestId: string; text: string; images: { data: string; mimeType: string }[]; attachments?: PromptAttachment[] }
	| TreeResponse
	| { type: "node_event"; requestId?: string; event: string; nodeId?: string; terminalId?: string; conversationId?: string; data?: Record<string, unknown>; error?: string }
	| {
			type: "ready";
			clientId: string;
			/** Running pi-harness package version, independent of the pi SDK version. */
			serverVersion: string;
			/** Wire-protocol version (server/protocol-version.ts). The client
			 *  compares it against its own copy — a mismatch means the page was
			 *  loaded before an app update and must be refreshed. */
			protocolVersion?: number;
	  }
	| { type: "snapshot"; state: UiState }
	| {
			/** Incremental snapshot: everything EXCEPT `messages` travels in
			 *  `state`, and only messages appended since baseRev ride in
			 *  `appended`. Persisted messages are content-immutable with stable
			 *  ids, so any mid-array change/truncation (switch session, fork,
			 *  compaction) makes the server fall back to a full snapshot instead.
			 *
			 *  Droppable under backpressure exactly like `snapshot`: a dropped
			 *  delta breaks the client's rev chain, and the next surviving full
			 *  snapshot (or the client's get_state after detecting the gap)
			 *  reconciles — memory stays bounded, correctness self-heals. */
			type: "snapshot_delta";
			conversationId: string;
			rev: number;
			baseRev: number;
			appended: UiMessage[];
			state: Omit<UiState, "messages">;
	  }
	| {
			// Per-project running-conversation list (see ConversationSummary):
			// only conversations of the CURRENT cwd that are listed. activeId is
			// the active conversation even when it isn't listed (fresh chat).
			type: "conversations";
			conversations: ConversationSummary[];
			activeId: string;
	  }
	| {
			type: "tool_delta";

			parentToolCallId?: string;
			conversationId: string;
			/** Per-conversation monotonic sequence, shared with message_delta —
			 *  a gap tells the client to resync via get_state. */
			seq: number;
			toolCallId: string;
			toolName: string;
			delta: string;
			/** SDK partial results replace output; user_bash chunks append. */
			replace?: boolean;
	  }
	/** Live assistant-message increment (thinking/text deltas + usage) that
	 *  deliberately BYPASSES the snapshot channel: send() drops snapshots under
	 *  backpressure, but this message is small and must always get through, so
	 *  big sessions keep rendering live even when full snapshots are dropped.
	 *  seq is per-conversation monotonic — a gap tells the client to resync via
	 *  get_state. The next snapshot remains authoritative and reconciles any
	 *  drift (deltas only patch streamingMessage + stats.tokens). */
	| {
			type: "message_delta";
			conversationId: string;
			seq: number;
			messageId: string;
			usage: { input: number; output: number; total: number } | null;
			assistantMessageEvent: {
				type: string;
				contentIndex?: number;
				delta?: string;
				summaryDelta?: boolean;
				/** The end frame can reclassify provider narration as prose. */
				finalBlock?: UiTextBlock | UiThinkingBlock;
				toolCall?: UiToolCallBlock;
			};
	  }
	/** A tool FINISHED executing (SDK tool_execution_end). Unlike toolResult
	 *  snapshot messages, this arrives the moment the command exits — before
	 *  the model's next response starts — so the UI can show "done, waiting
	 *  for the model" instead of an indefinite "running". */
	| {
			type: "tool_status";
			skill?: { name: string; path: string };
			conversationId?: string;
			startedAt?: number;
			completedAt?: number;
			/** A start notification carries true. The matching end carries false. */
			running?: boolean;
			argumentsText?: string;
			parentToolCallId?: string;
			toolCallId: string;
			toolName: string;
			isError: boolean;
			/** Exit code when the tool result carries one (bash returns it in details). */
			exitCode?: number;
			/** tool_execution_start → tool_execution_end, in ms. */
			durationMs?: number;
	  }
	// -- terminal ------------------------------------------------------------
	| { type: "terminal_output"; workspaceId?: string; terminalId: string; data: string; reset?: boolean }
	| { type: "terminal_exit"; workspaceId?: string; terminalId: string; exitCode: number | null }
	/** Full list for ONE workspace. Sent on attach, workspace switch, and every
	 *  spawn/exit/kill; the client replaces its tabs with it. */
	| { type: "terminal_list"; workspaceId?: string; terminals: TerminalInfo[] }
	// -- command list (.pi/commands.json) ------------------------------------
	| { type: "commands"; cwd: string; commands: CommandDef[]; path: string }
	/** The slash-command catalog for the chat input (builtin + extension +
	 *  prompt template + skill commands). Pushed on attach, on project switch
	 *  and on request (get_commands). */
	| { type: "slash_commands"; commands: SlashCommandInfo[] }
	| { type: "reload_status"; conversationId: string; requestId: string; phase: "running" | "done"; timestamp: number; durationMs?: number; extensions?: number; skills?: number; prompts?: number; resources?: { extensions: string[]; skills: string[]; prompts: string[] }; errors?: { path: string; message: string }[] }
	| { type: "notice"; conversationId?: string; level: "info" | "warning" | "error"; text: string }
	/** The watched git dir changed outside the panel (terminal commit,
	 *  CLI, IDE) — the client should re-run its scm_status query. */
	| { type: "scm_changed" }
	/** Sent every ~10s so clients can detect half-open connections. */
	| { type: "heartbeat" }
	| { type: "cwd_result"; requestId: string; cwd: string; ok: boolean; error?: string; timing?: { startedAt: number; preparedAt: number; snapshotAt: number } }
	| { type: "sessions"; cwd: string; sessions: SessionSummary[] }
	/** Filename matches for the global search panel (reqId echo). Always sent
	 *  in reply to a search_files request — ok:false means the walk failed. */
	| {
			type: "search_files_result";
			cwd: string;
			reqId: number;
			ok: boolean;
			results: FileSearchResult[];
			/** Walk stopped early (result/time/entry budget hit). */
			truncated?: boolean;
	  }
	/** One batch of code-search matches for reqId; done=true ends the stream. */
	| { type: "search_content_result"; cwd: string; reqId: number; ok: boolean; done: boolean; truncated?: boolean; error?: string; matches: ContentSearchMatch[] }
	| { type: "projects"; projects: ProjectSummary[] }
	| { type: "project_workspaces"; catalog: ProjectWorkspaceCatalog }
	| { type: "project_workspace_result"; requestId: string; ok: boolean; error?: string; workspaceId?: string }
	| { type: "conversation_files_checked"; cwd: string; reqId: number; paths: string[] }
	| { type: "git_branch"; cwd: string; branch: string | null; detached: boolean; notRepo?: boolean }
	/** Directory listing for the workspace picker (see `browse_dirs`). */
	| ({ type: "dir_browse" } & DirBrowse)
	| {
			type: "files";
			cwd: string;
			error?: { code: "missing" | "not_directory" | "denied" | "unavailable"; message: string };
			path: string;
			parent: string | null;
			entries: FileEntry[];
			/**
			 * The directory had more entries than the platform cap (win32: 2000,
			 * posix: 500) — the list was cut short. UI shows a hint when true.
			 */
			truncated: boolean;
	  }
	/** Content of a workspace file for the preview panel. */
	/** The server fs.watches the currently-listed directory and pushes this on
	 *  any file change so the client can refresh the listing instantly
	 *  (path = the listed directory; unknown/unsupported fs falls back to the
	 *  10s polling). */
	| { type: "file_changed"; path: string }
	| PromptResult
	| { type: "file_result"; operation: "read" | "write"; requestId?: string; cwd: string; path: string; ok: boolean; version?: string; error?: string; conflict?: boolean; conversationId?: string; evidenceId?: string; errorCode?: "evidence_unavailable" | "stale_evidence" }
	| {
			type: "file_content";
			requestId?: string;
			conversationId?: string;
			evidence?: FileEvidenceView;
			/** Original one-based offset for an evidence preview window. */
			startLine?: number;
			version?: string;
			cwd: string;
			path: string;
			name: string;
			/**
			 * Preview category: media kinds render via the /api/file HTTP
			 * endpoint (text stays empty); "none" means not previewable.
			 */
			kind: "image" | "video" | "text" | "sqlite" | "none";
			text: string;
			truncated: boolean;
			binary: boolean;
			/** Total line count of the *read* portion (equal to lines in text). */
			lines: number;
			/** Total file size in bytes. */
			size: number;
	  }
	| { type: "models"; models: ModelInfo[]; accounts?: ModelAccount[] }
	// -- source-control panel results (see scm_status / scm_filediff / scm_commit) --
	| {
			type: "scm_data";
			cwd: string;
			reqId: number;
			kind: "status" | "history" | "filediff" | "commit" | "diff";
			base?: string;
			ok: boolean;
			error?: string;
			/** status payload — fields optional so one wire type carries every
			 *  kind; the client reads the ones matching `kind`. */
			notRepo?: boolean;
			branch?: string;
			detached?: boolean;
			upstream?: string | null;
			ahead?: number;
			behind?: number;
			upstreamGone?: boolean;
			files?: ScmFileEntry[];
			branches?: ScmBranchEntry[];
			worktrees?: ScmWorktree[];
			worktreesError?: string;
			stats?: Record<string, [number, number]>;
			history?: ScmCommitEntry[];
			/** filediff payload */
			stagedText?: string;
			worktreeText?: string;
			untracked?: boolean;
			untrackedText?: string;
			untrackedKind?: "text" | "binary" | "directory";
			untrackedTruncated?: boolean;
			/** commit payload */
			text?: string;
			/** diff payload: untracked files left out of `text` (count cap). */
			omittedUntracked?: number;
			/** diff payload: the full-file context exceeded the output cap, so `text` has 3 lines of context. */
			reducedContext?: boolean;
  }
	| {
			type: "path_completions";
			completions: { name: string; path: string; type: "dir" | "file" }[];
	  }
	| { type: "widgets"; conversationId: string; widgets: { key: string; lines: string[] }[] }
	| { type: "statuses"; conversationId: string; statuses: { key: string; text: string | undefined }[] }
	| {
			type: "dialog";
			conversationId: string;
			source: string;
			id: string;
			kind: "select" | "confirm" | "input" | "editor" | "ask" | "form";
			form?: OmpForm;
			questions?: UiAskQuestion[];
			timeoutMs?: number;
			optionDetails?: { description?: string }[];
			initialIndex?: number;
			selectionMarker?: "radio" | "checkbox";
			checkedIndices?: number[];
			markableCount?: number;
			secret?: boolean;
			title: string;
			args: unknown[];
	  }
	/** The server resolved (or abandoned) a dialog — the client must close it. */
	| { type: "extension_ui_reset"; conversationId: string }
	| { type: "extension_editor"; conversationId: string; id: string; text: string }
	| { type: "extension_title"; conversationId: string; title: string }
	| { type: "dialog_closed"; conversationId: string; id: string }
	// -- self-update ----------------------------------------------------------
	/** Result of a check_update run (current/latest from the npm registry). */
	| {
			type: "update_status";
			/** Version of the RUNNING process (from its own package.json). */
			current: string;
			latest: string | null;
			/** Publish timestamp (ISO) of the latest version — lets the UI hint
			 * when it was just published and registry caches may lag. */
			latestPublishedAt: string | null;
			upToDate: boolean;
			error?: string;
	  }
	// -- goal / review -------------------------------------------------------
	/** Goal status pushed whenever it changes (set / review start-end / verdict).
	 *  Review result CARDS are inserted into the main conversation flow as real
	 *  custom messages (rendered like an attachment card), so they persist across
	 *  snapshots/reconnects — this only drives the goal bar status. */

	/** Current settings state (system prompt mode/text, enabled skills &
	 *  extensions, saved presets). Pushed on attach and after every settings
	 *  change. */
	| { type: "settings_state"; settings: UiSettingsState }
	// -- plugins (<dataDir>/plugins) -----------------------------------------
	/** Installed-plugin catalog. Pushed on attach (the dir is re-scanned each
	 *  time so freshly dropped plugins appear without a server restart) and
	 *  after every plugins_reload. `epoch` increments on every server-side
	 *  reload; the frontend uses it as an import-cache buster so changed
	 *  bundles are actually re-fetched. */
	| { type: "plugins"; plugins: UiPluginInfo[]; epoch: number }
	/** App-level message from a plugin's server side to its client bundles.
	 *  Broadcast to every connected socket (plugins have no per-client state
	 *  in v1); the frontend fans it out to the matching loaded view. */
	| { type: "plugin_data"; pluginId: string; payload: unknown }
	// -- background tasks ---------------------------------------------------
	/** The background-server list (servers the agent left running, detected via
	 *  listening-port diffs around bash tool runs). Per CLIENT, not per
	 *  conversation — the list survives conversation switches/ends and only
	 *  empties when the tasks are stopped (individually or all at once) or the
	 *  process exits on its own. Pushed on change, on attach and on request. */

/** Node workbench profiles contain metadata only; credentials never enter state snapshots. */
export type NodePolicy = "readonly" | "confirm" | "auto" | "off";
export interface NodeProfile {
	id: string; name: string; group: string; host: string; port: number; username: string;
	auth: "password" | "key" | "agent"; keyPath?: string; localKeyPath?: string; localAuth?: "password" | "key" | "agent"; localUsername?: string; defaultDir: string; fingerprint?: string;
	/** Non-secret Xshell metadata and per-client effective authentication status. */
	sourceCredential?: boolean; xshellVersion?: string;
	authStatus?: "source" | "local" | "missing" | "locked" | "unsupported";
	hasSecret?: boolean; sourceId?: string; sourceKey?: string; sourceMissing?: boolean;
	unsupported?: string[]; policy?: NodePolicy; lastConnected?: number;
}
export interface NodeSource {
	id: string; kind: "xshell" | "ssh"; path: string; enabled: boolean;
	lastSync?: number; error?: string; count: number; groups: number; changes?: string[];
	/** SSH config selection only; Xshell sources always sync all entries. */
	selectedKeys?: string[];
}

/** Wiki HTTP API. Workspace and request identity are checked at the boundary. */
export interface WikiConversationResult { conversationId: string; sessionId?: string }
export interface WikiChatSummary { id: string; title: string; updated: number; references: string[]; documentPath?: string }
export interface WikiProjectReference { workspaceId: string; workspaceName: string; path: string; name: string }
export interface WikiChatContext { sessionId: string; references: string[] }
export interface WorkspaceFileCreated { path: string }
export type NotebookText = string | string[];
export interface NotebookCellOutput {
	output_type: string;
	name?: string;
	text?: NotebookText;
	traceback?: string[];
	data?: Record<string, NotebookText>;
}
export interface NotebookRunResult { outputs: NotebookCellOutput[]; execution_count: number }
export type NotebookRunEvent = { output: NotebookCellOutput } | { result: NotebookRunResult } | { error: string };
export interface WikiEntry {
	path: string;
	name: string;
	kind: "directory" | "document" | "code" | "pdf" | "image" | "other";
	size: number;
	modified: number;
	tags: string[];
	title?: string;
	symlink?: boolean;
}
export interface WikiLink { path: string; snippet: string; line: number }
/** Responses for document-content and write; references load independently. */
export interface WikiDocumentContent {
	entry: WikiEntry;
	/** Canonical, library-relative path for an in-library symbolic link. */
	sourcePath?: string;
	readOnlyReason?: "symlink" | "manifest" | "evidence";
	text?: string;
	version: string;
	editable: boolean;
}
export interface WikiDocumentReferences { backlinks: WikiLink[] }
export interface WikiDocument extends WikiDocumentContent, WikiDocumentReferences {}
export type WikiSearchScope = "all" | "name" | "body";
export interface WikiSearchResult extends WikiLink { kind: WikiEntry["kind"]; page?: number; nameMatch?: boolean }
export interface WikiChange {
	path: string;
	before: string | null;
	after: string | null;
	binary: boolean;
	undone: boolean;
	additions: number;
	deletions: number;
	approximate?: boolean;
	truncated?: boolean;
}
export interface WikiDeletion {
	path: string;
	kind: "file" | "directory";
	files: number;
	folders: number;
	bytes: number;
	restoredPath?: string;
}
export interface WikiDeletionPreview extends WikiDeletion { version: string }
export interface WikiApiError { error: string; code?: "version_conflict" | "deletion_changed" | "deletion_limit" | "deletion_protected" | "restore_exists" | "restore_incomplete"; }
export interface WikiRevision {
	/** Stable native Wiki session identity; absent on legacy changes. */
	sessionId?: string;
	/** Attribution is absent on legacy records; never attach those to a new chat. */
	conversationId?: string;
	requestId?: string;
	assistantTimestamp?: number;
	id: string;
	at: number;
	author: "pi" | "omp" | "user";
	title: string;
	changes: WikiChange[];
	deletion?: WikiDeletion;
	skipped: string[];
}
export interface WikiIndexIssue {
	path: string;
	size?: number;
	reason: "file-size" | "byte-budget" | "entry-limit" | "depth-limit" | "unreadable";
	/** A whole directory has not been scanned; its descendants are not counted. */
	subtree?: boolean;
}
export interface WikiIndexStatus {
	indexed: number;
	total: number;
	/** Scanning stopped before all files could be counted. Display the total as a lower bound. */
	totalIsLowerBound: boolean;
	issues: WikiIndexIssue[];
}
export interface WikiState {
	entries: WikiEntry[];
	index?: WikiIndexStatus;
	tags: { name: string; count: number }[];
	revisions: WikiRevision[];
	running: boolean;
	limited: boolean;
}
export interface WikiDirectory {
	path: string;
	entries: WikiEntry[];
	nextOffset?: number;
}

export interface NodeAgentState {
	thinkingStatus?: ThinkingStatus | null;
	stats?: UiState["stats"];
	id: string;
	cwd: string;
	phase: "starting" | "ready" | "closed";
	running: boolean;
	sessionId?: string;
	sessionFile?: string;
	model?: { id: string; provider: string; name: string };
	models: { id: string; provider: string; name: string }[];
	thinkingLevel?: string;
	messages: UiMessage[];
	streamingMessage?: UiMessage;
	tools: { id: string; name: string; running: boolean; isError: boolean }[];
	terminalCommands?: { commandId: string; terminalId: string; status: "running" | "done" | "error"; lines?: number; durationMs?: number }[];
	dialogs: { id: string; method: "select" | "confirm" | "input" | "editor"; title: string; message?: string; options?: string[]; prefill?: string; commandFamily?: string }[];
	notice?: string;
	error?: string;
	editorText?: { id: string; text: string };
}

/** Global notes HTTP API; deliberately independent of agent sessions. */
export interface NoteInput { title: string; body: string; pinned: boolean }
export interface Note extends NoteInput { id: string; createdAt: number; updatedAt: number; version: number }
export interface NoteUpdate extends NoteInput { version: number }
export interface NoteDelete { version: number }
export interface NotesResponse { notes: Note[] }
export interface NoteResponse { note: Note }
export interface NoteDeleteResponse { ok: true }
export interface NoteErrorResponse { error: string }

/**
 * Playground HTTP API: running a Python code block on the host Python 3. Deliberately
 * independent of agent sessions — a Run never enters the model context and
 * never changes cwd. Server-sent events carry one Run; see `PlaygroundEvent`.
 */
export interface PlaygroundPythonStatus { available: boolean; command?: string; args?: string[]; version?: string; path?: string; reason?: string }
export interface PlaygroundLimits { timeoutMs: number; maxOutputBytes: number }
export interface PlaygroundStatus { enabled: boolean; locked: boolean; python: PlaygroundPythonStatus; limits: PlaygroundLimits }
export interface PlaygroundConfigInput { enabled: boolean; timeoutMs: number; maxOutputBytes: number; maxConcurrent: number }
/** Partial write to the global switch; absent fields keep their stored value. */
export type PlaygroundConfigPatch = Partial<PlaygroundConfigInput>;
export interface PlaygroundErrorResponse { error: string }
/** The scratch draft of the left-panel Playground page; one per install. */
export interface PlaygroundValue { text: string; isNull?: boolean }
export interface PlaygroundCase { id: string; args: PlaygroundValue[]; expected?: PlaygroundValue }
export interface PlaygroundMethod {
	id: string;
	name: string;
	returnType: string;
	parameters: { name: string; type: string }[];
	unsupported?: string;
}
export interface PlaygroundTests { methodId: string; cases: PlaygroundCase[] }
export interface PlaygroundTestConfig {
	mode: "program" | "methods";
	selectedMethod: string;
	casesByMethod: Record<string, PlaygroundCase[]>;
}
export interface PlaygroundCaseResult {
	id: string;
	status: "passed" | "failed" | "error" | "unasserted" | "skipped";
	actual?: string;
	expected?: string;
	error?: string;
	durationMs: number;
}
export interface PlaygroundScratch { content: string; updatedAt: number; tests?: PlaygroundTestConfig }
export type PlaygroundEvent =
	| { type: "case_start"; id: string }
	| { type: "case_result"; result: PlaygroundCaseResult }
	| { type: "start"; runId: string }
	| { type: "out"; stream: "stdout" | "stderr"; text: string }
	| { type: "end"; exitCode: number | null; durationMs: number; truncated: boolean; timedOut: boolean; compileError: boolean; needsProject: boolean }
	| { type: "error"; message: string };

/** Shared HTTP document resources; independent of agent sessions. */
export interface RichImageUpload { data: string }
export interface RichImageResult { path: string }
export interface LinkPreviewRequest { url: string }
export interface LinkPreview { url: string; title: string; description: string; imageUrl?: string; imageData?: string }

export interface PlaygroundFormatResult { code: string }

/** Playground language assistance uses HTTP, never arbitrary client-supplied LSP methods. */
export interface PythonTextEdit { from: number; to: number; text: string }
export interface PythonLanguageResult {
	items?: { label: string; detail?: string; info?: string; kind?: number; edit: PythonTextEdit; additionalEdits: PythonTextEdit[] }[];
	diagnostics?: { from: number; to: number; severity: "error" | "warning" | "info"; message: string }[];
	signatures?: string[];
}

/** Dedicated, installation-wide Playground assistant. No project capabilities. */
export interface PlaygroundChatContext {
	code: string;
	parameters: string;
	output: string;
	runVersion?: string;
	partial: boolean;
	stale: boolean;
	truncated: boolean;
}
export interface PlaygroundChatRequest {
	type: "playground_chat";
	action: "open" | "send" | "stop" | "new" | "switch" | "model" | "thinking" | "receipt";
	requestId: string;
	conversationId?: string;
	targetId?: string;
	text?: string;
	context?: PlaygroundChatContext;
	model?: { provider: string; id: string };
	thinking?: string;
}
export interface PlaygroundChatState {
	thinkingStatus?: ThinkingStatus | null;
	id: string;
	running: boolean;
	messages: UiMessage[];
	streaming?: UiMessage;
	model?: { provider: string; id: string; name: string };
	models: { provider: string; id: string; name: string }[];
	thinking: string;
	history: { id: string; title: string }[];
	proposals: { id: string; conversationId: string; base: string; version: string; code: string; explanation: string }[];
	error?: string;
	interrupted?: boolean;
}
export type PlaygroundChatEvent =
	| { type: "playground_chat_state"; state: PlaygroundChatState }
	| { type: "playground_chat_result"; result: PromptResult }
	| { type: "playground_chat_error"; requestId: string; error: string };

export interface ModelAccount {
	provider: string;
	name: string;
	loggedIn: boolean;
	enabled: boolean;
}
