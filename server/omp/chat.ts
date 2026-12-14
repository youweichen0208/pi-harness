import { OmpAudio } from "./audio.js";
import { activityEvent, applyActivity, applyUsage, initialActivity, nativeAgent, nativeGoal, nativeQuestion, nativeUsageLimit } from "./activity.js";
import { savedChildTranscript } from "./child-history.js";
import { childTranscript, defaultStream, eventFilter, optionalEvents, sideHistory } from "./inspection.js";
import { OmpDeltaAssembler } from "./delta-assembler.js";
import { projectRootKey } from "../terminal-registry.js";
import { OmpExtensionUi } from "./extension-ui.js";
import { OmpRemote } from "./remote.js";
import { WikiCapabilities } from "./wiki.js";
import type { WikiService } from "../wiki-service.js";
import { ompVersion } from "#omp-runtime";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CacheWarmingMode, ModelAccount, ClientMessage, OmpModelPickerRow, OmpStreamSettings, UiState, ServerMessage, SlashCommandInfo, UiMessage, UiTextBlock, UiThinkingBlock, UiToolCallBlock } from "../protocol.js";
import { initialOmpProfile, openManagedSession } from "./managed-session.js";
import { readOmpHistory, listOmpModels } from "./history.js";
import { isRecord } from "./framing.js";
import { displayArguments, projectMessageWithMap, projectModel, projectThinkingStatus, type OmpModel } from "./presentation.js";
import { OmpModelRequiredError, type OmpEnvelope, type OmpFrame } from "./transport.js";

type Emit = (message: ServerMessage) => void;
export interface ChatIdentity {
	id: string;
	cwd: string;
	owner: string;
	wiki?: boolean;
	documentPath?: string;
	references?: string[];
	created: number;
	file?: string;
	storageId?: string;
	title?: string;
	count: number;
	updated: number;
}
function strings(value: unknown) { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }

function commands(data: unknown): SlashCommandInfo[] {
	if (!Array.isArray(data)) return [];
	return data.flatMap(entry => {
		if (!isRecord(entry) || typeof entry.name !== "string") return [];
		const source = entry.source === "builtin" || entry.source === "skill" || entry.source === "extension" ? entry.source : "prompt";
		return [entry.name, ...strings(entry.aliases)].map(name => ({ name, source,
			description: typeof entry.description === "string" ? entry.description : undefined,
			argumentHint: isRecord(entry.input) && typeof entry.input.hint === "string" ? entry.input.hint : undefined }));
	});
}

/** One UI projection per OMP process. The only durable message source is the native transcript. */
export class OmpChat {
	readonly state: UiState;
	models: OmpModel[] = [];
	accounts: ModelAccount[] = [];
	commands: SlashCommandInfo[] = [];
	private runtime?: Awaited<ReturnType<typeof openManagedSession>>;
	private opening?: Promise<void>;
	readonly audio: OmpAudio;
	private ended = false;
	private epoch = 0;
	private admissions = 0;
	private transitioning = false;
	private tuiBuffer = "";
	private remote?: OmpRemote;
	get remotePrincipal() { return this.state.omp?.ready && !this.state.omp.tui ? this.remote?.principal : undefined; }
	private wiki?: WikiCapabilities;
	private cancelEpoch = 0;
	private deltaSequence = 0;
	private streamingNativeId?: string;
	private streamingUiId?: string;
	private deltaAssembler = new OmpDeltaAssembler();
	private activeModel?: OmpModel;
	private ui = new OmpExtensionUi(event => this.emit(event));
	private uiConnection?: { generation: string; reply: (frame: OmpFrame) => void };
	private deadlines = new Map<string, NodeJS.Timeout>();
	private toolTimes = new Map<string, { startedAt: number; completedAt?: number }>();

	constructor(readonly identity: ChatIdentity, private dataDir: string, private emit: Emit, private update: (save?: boolean, checkpoint?: boolean) => void, private wikiService: WikiService, private active: () => boolean) {
		const { id, cwd, owner } = identity;
		this.audio = new OmpAudio(id, (action, payload) => this.command(action, payload));
		this.state = { clientId: owner, cwd, workspaceId: projectRootKey(cwd) ?? cwd, conversationId: id, sessionId: id, sessionFile: identity.file,
			wiki: !!identity.wiki, omp: { activity: initialActivity(), desktopAudio: !identity.wiki && !!process.send && process.env.PI_WEB_DESKTOP_CLIENT_ID === owner, webRtcAudio: !identity.wiki, version: ompVersion, profile: initialOmpProfile(dataDir, identity.wiki ? "wiki" : "chat"), ready: false },
			rev: 0, version: 0, cwdEvents: [], messages: [], streamingMessage: null, isStreaming: false,
			model: null, thinkingLevel: "off", availableThinkingLevels: [], queue: { steering: [], followUp: [] }, tools: [],
			stats: { totalMessages: 0, cost: 0, tokens: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 }, contextUsage: { tokens: null, contextWindow: 0, percent: null } } };
	}
	get running() { return this.audio.active || !!this.state.omp?.tui || this.transitioning || this.admissions > 0 || this.state.isStreaming; }
	get busy() { return this.running || !!this.opening; }
	get initializing() { return this.opening; }
	get reusableBlank() {
		return !this.identity.wiki && !this.busy && !this.identity.count && !this.ui.hasDialogs(this.identity.id)
			&& !this.state.queue.steering.length && !this.state.queue.followUp.length;
	}
	get generation() { return this.runtime?.transport.generation; }
	get sessionDir() { return join(this.dataDir, "omp", "conversations", this.identity.storageId ?? this.identity.id); }
	get isOpen() { return !!this.runtime; }
	open() {
		if (this.ended) return Promise.reject(Error("Conversation closed"));
		if (this.opening) return this.opening;
		if (this.runtime) return Promise.resolve();
		this.opening = this.start().finally(() => { this.opening = undefined; });
		return this.opening;
	}
	private async start() {
		const generation = ++this.epoch;
		this.toolTimes.clear();
		this.state.activeTools = [];
		this.state.runSettings = undefined;
		const started = performance.now();
		const { id, owner, cwd, file } = this.identity;
		if (file && !existsSync(file) && this.identity.count) throw Error("Saved OMP transcript unavailable");
		try {
			const wiki = this.identity.wiki ? new WikiCapabilities(this.wikiService, cwd, id) : undefined;
			this.wiki = wiki;
			if (!wiki) this.remote = new OmpRemote(owner, id, this.emit, this.active, () => this.state.model?.vision === true);
			const hasSessionFile = !!file && existsSync(file) || (!this.identity.count && existsSync(this.sessionDir) && readdirSync(this.sessionDir).some(name => name.endsWith(".jsonl")));
			const runtime = await openManagedSession({ id, cwd: wiki ? join(this.dataDir, "omp", "wiki-workspaces", id) : cwd, workspace: cwd, owner: wiki ? cwd : owner, entry: wiki ? "wiki" : "chat", dataDir: this.dataDir,
				onProfile: profile => { if (!this.ended && generation === this.epoch) this.state.omp!.profile = profile; },
				systemPrompt: wiki ? "Assist the user in their Wiki library. Read and search documents using the registered Wiki tools. Only change a document when the user requests it. For updates, read its current version before writing." : undefined,
				sessionDir: this.sessionDir, askDialog: true, resume: hasSessionFile, tools: wiki?.tools ?? this.remote!.tools, schemes: wiki?.schemes ?? [],
				onEvent: (ev, reply) => { if (!this.ended && generation === this.epoch && !wiki?.handle(ev.frame, reply) && !this.remote?.handle(ev.frame, reply)) this.event(ev, reply); },
				onExit: error => {
					if (generation !== this.epoch || this.ended) return;
					wiki?.close(); this.remote?.close(); this.state.omp!.ready = false; this.state.isStreaming = false; this.state.streamingMessage = null; this.streamingNativeId = undefined; this.streamingUiId = undefined; this.deltaAssembler.clear(); this.state.activeTools = []; this.state.errorMessage = error.message;
					this.audio.closed(error); this.clearDialogs();
					const active = this.runtime; this.runtime = undefined;
					void active?.close().catch(() => {}); this.update(true);
				},
			});
			if (this.ended || generation !== this.epoch) { await runtime.close().catch(() => {}); return; }
			this.runtime = runtime;
			this.state.omp!.executable = runtime.executable;
			this.apply(runtime.state);
			await this.subscribe();
			await this.refresh();
			const [history] = await Promise.all([readOmpHistory(runtime.transport), this.refreshCatalogs()]);
			if (this.ended || generation !== this.epoch) return;
			history.forEach(m => this.outputUrl(m));
			this.state.messages = history;
			this.state.omp!.ready = true;
			this.state.omp!.needsModel = false;
			this.state.omp!.startupMs = Math.round(performance.now() - started);
			this.state.errorMessage = undefined;
			this.identity.count = history.length;
			this.update(true);
		} catch (error) {
			const runtime = this.runtime; this.runtime = undefined;
			await runtime?.close();
			this.remote?.close(); this.state.errorMessage = (error as Error).message;
			this.state.omp!.needsModel = error instanceof OmpModelRequiredError;
			this.update();
			if (!(error instanceof OmpModelRequiredError)) throw error;
		}
	}
	private questionRevision = 0;
	private agentRevision = 0;
	private historyRevision = 0;
	private changingStream = false;
	private async subscribe(settings?: OmpStreamSettings) {
		const runtime = this.runtime;
		if (!runtime) throw Error("OMP unavailable");
		const a = this.state.omp!.activity!;
		const previous = a.stream ?? defaultStream();
		const next = settings ?? previous;
		if (!["delta", "full"].includes(next.messageUpdates) || !["off", "events", "progress"].includes(next.subagents)) throw Error("Invalid OMP subscription");
		const events = eventFilter(next.omitted);
		const transport = runtime.transport;
		const filter = (events: string[] | null, messageUpdates: string) => transport.request("set_event_filter", { events, messageUpdates });
		await filter(events, next.messageUpdates);
		if (this.identity.wiki) return;
		try {
			await transport.request("set_subagent_subscription", { level: next.subagents });
		} catch (error) {
			if (settings) await filter(eventFilter(previous.omitted), previous.messageUpdates).catch(() => {});
			throw error;
		}
		if (runtime !== this.runtime) return;
		a.optionalEvents = optionalEvents;
		a.stream = { subagents: next.subagents, messageUpdates: next.messageUpdates, omitted: [...new Set(next.omitted)] };
		if (next.subagents !== "events") a.agentEvents = [];
		if (next.omitted.includes("cache_warming_end") || next.omitted.includes("cache_warming_start")) a.warming = false;
	}
	async setStream(settings: OmpStreamSettings) {
		if (this.identity.wiki || !this.active() || !settings || this.busy || this.changingStream) throw Error("Wait for the OMP session to settle");
		this.changingStream = true;
		try { await this.subscribe(settings); }
		finally { this.changingStream = false; this.update(); }
	}
	private settledRevision = 0;
	private activityRevision = 0;
	private sourceRegistered = false;
	revokeWikiSource() { this.wiki?.revokeSource(); }
	async wikiSource(root?: string, authorized?: () => boolean) {
		if (!this.wiki || !root && !this.sourceRegistered) return;
		await this.wiki.selectSource(root, authorized);
		try {
			const { data } = await this.command("set_host_tools", { tools: this.wiki.tools });
			if (!isRecord(data) || !Array.isArray(data.toolNames) || data.toolNames.length !== this.wiki.tools.length || this.wiki.tools.some(t => !(data.toolNames as unknown[]).includes(t.name))) throw Error("OMP Wiki source registration failed");
			this.sourceRegistered = !!root;
			this.state.tools = this.wiki.tools.map(t => t.name);
		} catch (error) { this.wiki.revokeSource(); throw error; }
	}
	setPermission(key: "browserGlobal" | "desktop", enabled: boolean, version: string) {
		if (!this.remote || this.identity.wiki || this.state.omp?.tui) throw Error("Desktop permission unavailable");
		this.remote.permission(key, enabled, version);
		this.state.omp!.permissions = this.remote.permissions; this.update();
	}
	// These two native setters are session scoped. get_state does not disclose
	// their initial values. Show only what this RPC connection has confirmed.
	async setAutoRetry(enabled: boolean) {
		const generation = this.generation;
		await this.command("set_auto_retry", { enabled });
		if (this.state.runSettings && this.generation === generation) this.state.runSettings.autoRetry = enabled;
	}
	async setCacheWarmingMode(mode: CacheWarmingMode) {
		const generation = this.generation;
		const { data } = await this.command("set_cache_warming", { mode });
		if (!isRecord(data) || data.mode !== "off" && data.mode !== "streaming" && data.mode !== "idle") throw Error("Invalid OMP cache warming response");
		if (this.state.runSettings && this.generation === generation) this.state.runSettings.cacheWarming = data.mode;
	}
	private apply(data: Record<string, unknown>, currentActivity = true) {
		this.state.omp!.permissions = this.remote?.permissions;
		if (!this.identity.wiki) this.state.omp!.continueShortcuts = strings(data.continueShortcuts).filter(s => s === "." || s === "c");
		if (data.sessionId !== this.identity.id) throw Error("OMP changed the bound session");
		if (typeof data.sessionFile === "string") this.identity.file = this.state.sessionFile = data.sessionFile;
		if (typeof data.sessionName === "string" && data.sessionName.trim()) this.identity.title = data.sessionName.trim().slice(0, 120);
		this.activeModel = projectModel(data.model);
		this.state.model = this.activeModel ?? null;
		this.state.thinkingLevel = String(data.configuredThinkingLevel ?? data.thinkingLevel ?? "off");
		this.state.availableThinkingLevels = strings(data.thinkingLevels);
		this.state.thinkingStatus = projectThinkingStatus(data, this.activeModel);
		this.state.tools = Array.isArray(data.dumpTools) ? data.dumpTools.flatMap(t => isRecord(t) && typeof t.name === "string" ? [t.name] : []) : [];
		this.state.omp!.tokensPerSecond = typeof data.tokensPerSecond === "number" && Number.isFinite(data.tokensPerSecond) ? data.tokensPerSecond : null;
		if ("usageLimit" in data) this.state.omp!.usageLimit = nativeUsageLimit(data.usageLimit);
		if (currentActivity) {
			applyActivity(this.state.omp!.activity!, data);
			this.state.isStreaming = data.isSettled !== true;
			if (data.isSettled === true) this.state.activeTools = [];
		}
		this.state.runSettings = {
			autoCompaction: data.autoCompactionEnabled === true,
			autoRetry: this.state.runSettings?.autoRetry,
			cacheWarming: this.state.runSettings?.cacheWarming,
			...(typeof data.fastModeEnabled === "boolean" ? { fastMode: data.fastModeEnabled } : {}),
			...(typeof data.fastModeActive === "boolean" ? { fastModeActive: data.fastModeActive } : {}),
			...(typeof data.slowModeSupported === "boolean" ? { slowModeSupported: data.slowModeSupported } : {}),
			...(typeof data.slowModeEnabled === "boolean" ? { slowMode: data.slowModeEnabled } : {}),
			...(data.steeringMode === "all" || data.steeringMode === "one-at-a-time" ? { steeringMode: data.steeringMode } : {}),
			...(data.followUpMode === "all" || data.followUpMode === "one-at-a-time" ? { followUpMode: data.followUpMode } : {}),
			...(data.interruptMode === "immediate" || data.interruptMode === "wait" ? { interruptMode: data.interruptMode } : {}),
		};
		if (isRecord(data.queuedMessages)) this.state.queue = { steering: strings(data.queuedMessages.steering), followUp: strings(data.queuedMessages.followUp) };
		if (isRecord(data.contextUsage)) {
			const { tokens, contextWindow, percent } = data.contextUsage;
			this.state.stats = { ...this.state.stats, contextUsage: { tokens: typeof tokens === "number" ? tokens : null, contextWindow: typeof contextWindow === "number" ? contextWindow : 0, percent: typeof percent === "number" ? percent : null } };
		}
	}
	private clearDialogs() {
		this.ui.synchronize(this.identity.id, undefined);
		this.uiConnection = undefined;
		for (const timer of this.deadlines.values()) clearTimeout(timer);
		this.deadlines.clear();
	}
	replayDialogs(send: Emit) { this.ui.replay(this.identity.id, send); this.remote?.replay(send); }
	dialog(id: string, value: Extract<ClientMessage, { type: "dialog_response" }>["value"]) {
		if (this.remote?.answer(id, value)) return;
		const ui = this.uiConnection;
		if (!ui) throw Error("Stale OMP dialog");
		this.ui.reply({ type: "dialog_response", conversationId: this.identity.id, id, value }, this.identity.id, ui.generation, response => {
			ui.reply(response);
			if (response.id) { clearTimeout(this.deadlines.get(response.id)); this.deadlines.delete(response.id); }
		});
	}
	private event(ev: OmpEnvelope, reply: (frame: OmpFrame) => void) {
		const { frame } = ev, { type } = frame, conversationId = this.identity.id;
		if (type === "extension_ui_request" && typeof frame.id === "string") {
			this.uiConnection = { generation: ev.generation, reply };
			const id = frame.id;
			if (frame.method === "cancel" && typeof frame.targetId === "string") { clearTimeout(this.deadlines.get(frame.targetId)); this.deadlines.delete(frame.targetId); }
			const modal = ["select","confirm","input","editor","ask","form"].includes(String(frame.method));
			try {
				this.ui.observe(ev);
				if (modal && typeof frame.timeout === "number" && frame.timeout > 0) {
					const timer = setTimeout(() => {
						this.deadlines.delete(id);
						this.ui.observe({ ...ev, frame: { type, method: "cancel", targetId: id, id } });
						try { reply({ type: "extension_ui_response", id, cancelled: true, timedOut: true }); } catch { /* process closed */ }
					}, Math.min(frame.timeout, 2147483647));
					this.deadlines.set(id, timer);
				}
				if (!modal && !["cancel","notify","open_url","set_editor_text","setStatus","setTitle","setWidget"].includes(String(frame.method))) reply({ type: "extension_ui_response", id, cancelled: true });
			} catch (error) {
				if (modal) reply({ type: "extension_ui_response", id, cancelled: true });
				this.emit({ type: "notice", conversationId, level: "error", text: (error as Error).message });
			}
			return;
		}
		if (type === "rpc_frame_error" || type === "notice" && frame.source === "session-persistence") {
			const text = type === "rpc_frame_error" ? "OMP could not deliver an event because it exceeded the protocol size limit" : "OMP could not save the session. Check write access and available disk space.";
			this.state.errorMessage = text;
			this.emit({ type: "notice", conversationId, level: "error", text });
			this.update();
			return;
		}
		if (this.transitioning) return;
		if (type.startsWith("live_") || type.startsWith("dictation_")) return this.audio.event(frame);
		if (type === "btw_record" || type === "btw_delta") this.questionRevision++;
		if (type === "subagent_lifecycle" || type === "subagent_progress") this.agentRevision++;
		activityEvent(this.state.omp!.activity!, type, frame);
		if (type === "agent_start" || type === "session_settled" || type === "prompt_result") this.activityRevision++;
		if (type === "prompt_result") {
			// A prompt can finish before an asynchronous job or queued turn.
			if (frame.sessionSettled !== true) this.state.isStreaming = true;
			// Only get_state distinguishes a background job from queued or admitted work.
			void this.refresh().catch(() => {});
			if (frame.status === "error" && isRecord(frame.error)) this.state.errorMessage = String(frame.error.message ?? "OMP request failed").slice(0,8000);
		}
		if (type === "tool_execution_update" || type === "tool_stream_update") {
			const partial = frame.partialResult;
			const preview = isRecord(frame.update) && Array.isArray(frame.update.files)
				? frame.update.files.slice(0, 32).filter(isRecord).flatMap(file => [file.path, file.error ?? file.diff ?? file.notice].filter(v => typeof v === "string")).join("\n")
				: undefined;
			const output = isRecord(partial) && Array.isArray(partial.content)
				? partial.content.flatMap(b => isRecord(b) && b.type === "text" && typeof b.text === "string" ? [b.text] : []).join("\n")
				: typeof frame.update === "string" ? frame.update : preview ?? frame.delta ?? frame.text ?? frame.output;
			if (typeof output === "string" && typeof frame.toolCallId === "string") this.emit({ type: "tool_delta", conversationId, seq: ++this.deltaSequence, toolCallId: frame.toolCallId, toolName: String(frame.toolName ?? ""), delta: output.slice(-64000), replace: true });
		}
		if (type === "agent_start") {
			this.historyRevision++;
			this.state.isStreaming = true;
			this.state.errorMessage = undefined;
		}
		if (type === "message_start" || type === "message_update" || type === "message_end") {
			const assembled = this.deltaAssembler.apply(type, frame);
			const projected = projectMessageWithMap(assembled, this.state.messages.length);
			const m = projected?.message;
			const nativeId = typeof frame.messageId === "string" ? frame.messageId : undefined;
			if (m) this.outputUrl(m, type === "message_end");
			if (type === "message_end") {
				this.historyRevision++;
				const closesStream = m?.role === "assistant" && (!this.streamingNativeId || !nativeId || nativeId === this.streamingNativeId)
					|| (!m && !!this.streamingNativeId && nativeId === this.streamingNativeId);
				if (m) {
					if (closesStream && this.streamingUiId) m.id = this.streamingUiId;
					if (m.todos) {
						this.activityRevision++;
						this.state.omp!.activity!.todos = m.todos;
					}
					this.state.messages.push(m); this.identity.count = this.state.messages.length;
					if (m.role === "user" && !this.identity.title) this.identity.title = m.content.flatMap(b => b.type === "text" ? [b.text] : []).join(" ").trim().slice(0, 96);
					if (m.stopReason === "error") this.state.errorMessage = m.errorMessage;
				}
				if (closesStream) {
					this.state.streamingMessage = null;
					this.streamingNativeId = undefined;
					this.streamingUiId = undefined;
				}
				// Deltas bypass the workbench's snapshot timer. Commit this row
				// before the first delta of another message can replace it.
				if (closesStream || m?.role === "user") {
					this.update(false, true);
					return;
				}
			} else if (m?.role === "assistant" && projected) {
				if (type === "message_start" || !this.streamingUiId || (nativeId && this.streamingNativeId && nativeId !== this.streamingNativeId)) {
					// Tool results normally share a throttled snapshot. A fast model
					// can start another batch (even reusing the same IDs) first.
					// Publish the previous results before installing the new stream
					// so its first delta cannot overtake or duplicate that snapshot.
					if (this.state.messages.at(-1)?.role === "toolResult") this.update(false, true);
					this.streamingNativeId = nativeId;
					this.streamingUiId = m.id;
				} else {
					if (!this.streamingNativeId && nativeId) this.streamingNativeId = nativeId;
					m.id = this.streamingUiId;
				}
				this.state.streamingMessage = m;
				const event = frame.assistantMessageEvent;
				if (type === "message_update" && isRecord(event)) {
					const eventType = String(event.type);
					const nativeIdx = typeof event.contentIndex === "number" ? event.contentIndex : undefined;
					const mappedIdx = nativeIdx !== undefined ? projected.indexMap.get(nativeIdx) : undefined;
					const isNarration = nativeIdx !== undefined && projected.narrationIndices.has(nativeIdx);
					const usage = m.usage ? { input: m.usage.input, output: m.usage.output, total: m.usage.input + m.usage.output } : null;
					const candidate = mappedIdx !== undefined ? m.content[mappedIdx] : undefined;
					if ((eventType === "text_delta" || eventType === "thinking_delta") && typeof event.delta === "string"
						&& (candidate?.type === "text" || candidate?.type === "thinking" && !candidate.redacted) && !candidate.truncated) {
						const wireType = eventType === "thinking_delta" && isNarration ? "text_delta" : eventType;
						this.emit({
							type: "message_delta", conversationId, seq: ++this.deltaSequence, messageId: m.id, usage,
							assistantMessageEvent: {
								type: wireType,
								contentIndex: mappedIdx,
								delta: event.delta,
								...(wireType === "thinking_delta" ? { summaryDelta: true } : {}),
							},
						});
					} else if ((eventType === "thinking_end" || eventType === "text_end") &&
						(candidate?.type === "text" || candidate?.type === "thinking")) {
						this.emit({
							type: "message_delta", conversationId, seq: ++this.deltaSequence, messageId: m.id, usage,
							assistantMessageEvent: { type: isNarration ? "text_end" : eventType, contentIndex: mappedIdx,
								finalBlock: candidate as UiTextBlock | UiThinkingBlock },
						});
					} else if (eventType === "toolcall_start" || eventType === "toolcall_delta" || eventType === "toolcall_end") {
						if (candidate?.type === "toolCall" && candidate.id) {
							if (eventType !== "toolcall_end") candidate.generating = true;
							this.emit({
								type: "message_delta", conversationId, seq: ++this.deltaSequence, messageId: m.id, usage,
								assistantMessageEvent: { type: eventType, contentIndex: mappedIdx, toolCall: candidate as UiToolCallBlock },
							});
						}
					}
				}
			}
		}
		if (type === "config_update") {
			const nextModel = projectModel(frame.model);
			if (nextModel) { this.activeModel = nextModel; this.state.model = nextModel; }
			if (typeof frame.thinkingLevel === "string") {
				this.state.thinkingLevel = frame.thinkingLevel;
				this.state.thinkingStatus = projectThinkingStatus({ thinkingLevel: frame.thinkingLevel, thinkingLevels: this.state.availableThinkingLevels }, this.activeModel);
			}
			void this.refresh().catch(() => {});
		}
		if (type === "thinking_level_changed") {
			const configured = typeof frame.configured === "string" ? frame.configured : typeof frame.thinkingLevel === "string" ? frame.thinkingLevel : undefined;
			const effective = typeof frame.resolved === "string" ? frame.resolved : typeof frame.thinkingLevel === "string" ? frame.thinkingLevel : undefined;
			if (configured) this.state.thinkingLevel = configured;
			this.state.thinkingStatus = projectThinkingStatus({ configuredThinkingLevel: configured, thinkingLevel: effective, thinkingLevels: this.state.availableThinkingLevels }, this.activeModel);
		}
		if (type === "session_info_update" && typeof frame.title === "string" && frame.title.trim()) {
			this.identity.title = frame.title.trim().slice(0, 120);
		}
		if (type === "model_changed" || type === "config_warnings_changed" || type === "todo_reminder" || type === "todo_auto_clear" || type === "advisor_cost_changed") {
			void this.refresh().catch(() => {});
		}
		if (type === "advisor_yielded") {
			this.emit({ type: "notice", conversationId, level: "info", text: "OMP advisor yielded" });
		}
		if (type === "ttsr_triggered" && Array.isArray(frame.rules)) {
			const names = frame.rules.filter(isRecord).map(r => typeof r.name === "string" ? r.name : typeof r.path === "string" ? r.path : "").filter(Boolean);
			if (names.length) this.emit({ type: "notice", conversationId, level: "info", text: `OMP rule triggered: ${names.slice(0, 5).join(", ")}` });
		}
		if (type === "irc_message" && isRecord(frame.message)) {
			const content = typeof frame.message.content === "string" ? frame.message.content
				: Array.isArray(frame.message.content) ? frame.message.content.flatMap(b => isRecord(b) && typeof b.text === "string" ? [b.text] : []).join(" ") : "";
			if (content.trim()) this.emit({ type: "notice", conversationId, level: "info", text: content.trim().slice(0, 4000) });
		}
		if (type === "retry_fallback_applied") {
			const detail = [frame.from, frame.to].filter(v => typeof v === "string" && v).join(" → ");
			if (detail) this.emit({ type: "notice", conversationId, level: "warning", text: `OMP fallback: ${detail}` });
		}
		if (type === "queue_update") this.state.queue = { steering: strings(frame.steering), followUp: strings(frame.followUp) };
		if (type === "tool_execution_start" || type === "tool_execution_end") {
			const toolCallId = String(frame.toolCallId), running = type === "tool_execution_start";
			const now = Date.now(), toolName = String(frame.toolName);
			const startedAt = running ? now : this.toolTimes.get(toolCallId)?.startedAt;
			if (startedAt !== undefined) this.toolTimes.set(toolCallId, { startedAt, ...(!running && { completedAt: now }) });
			const active = (this.state.activeTools ?? []).filter(t => t.toolCallId !== toolCallId);
			if (running) active.push({ toolCallId, toolName, startedAt: now });
			this.state.activeTools = active;
			const details = isRecord(frame.result) && isRecord(frame.result.details) ? frame.result.details : undefined;
			this.emit({ type: "tool_status", conversationId, toolCallId, toolName: String(frame.toolName), running, isError: frame.isError === true,
				startedAt, completedAt: running ? undefined : now,
				durationMs: running || startedAt === undefined ? undefined : Math.max(0, now - startedAt),
				exitCode: typeof details?.exitCode === "number" ? details.exitCode : undefined,
				argumentsText: isRecord(frame.args) ? displayArguments(frame.args).slice(0,64000) : undefined,
				parentToolCallId: typeof frame.parentToolCallId === "string" ? frame.parentToolCallId : undefined });
		}
		if (type === "session_settled") this.state.activeTools = [];
		if (type === "notice" && frame.source === "resume") {
			this.state.errorMessage = String(frame.message);
			void this.refresh().catch(() => {});
		}
		if (type === "notice" || type === "command_output" || type === "extension_error") this.emit({ type: "notice", conversationId, level: type === "extension_error" || frame.level === "error" ? "error" : "info", text: String(frame.message ?? frame.text ?? frame.error ?? frame.output ?? type).slice(0, 64000) });
		if (type === "available_commands_update") {
			this.commands = commands(frame.commands);
			// slash_commands has no conversation ID. Background chats refresh
			// their own list and publish it only when they become active.
			if (this.active()) this.emit({ type: "slash_commands", commands: this.commands });
		}
		if (type === "session_settled") { this.settledRevision++; this.wiki?.revokeSource(); this.state.isStreaming = false; this.state.streamingMessage = null; this.streamingNativeId = undefined; this.streamingUiId = undefined; this.deltaAssembler.clear(); void Promise.all([this.refresh(), this.history()]).catch(() => {}); }
		this.update(type === "session_settled" || type === "session_info_update");
	}
	private outputUrl(message: UiMessage, landed = false) {
		if (landed && message.role === "toolResult" && message.toolCallId) {
			const timed = this.toolTimes.get(message.toolCallId);
			if (timed?.completedAt !== undefined) {
				message.completedAt ??= timed.completedAt;
				message.durationMs ??= Math.max(0, timed.completedAt - timed.startedAt);
				this.toolTimes.delete(message.toolCallId);
			}
		}
		if (message.role === "toolResult" && message.toolCallId && message.content.some(b => b.type === "text")) {
			message.toolOutputUrl = "/api/tool-output?" + new URLSearchParams({ clientId: this.identity.owner, conversationId: this.identity.id, toolCallId: message.toolCallId, resultId: message.id });
		}
	}
	async history() {
		const runtime = this.runtime;
		if (!runtime) throw Error("OMP unavailable");
		const revision = ++this.historyRevision;
		const messages = await readOmpHistory(runtime.transport);
		if (runtime !== this.runtime || revision !== this.historyRevision) return;
		// A nested native notice can land while an assistant is still streaming.
		// Keep its original UI key when the authoritative page changes its index.
		const previous = new Map(this.state.messages.map(m => [m.id, m]));
		const used = new Set(messages.map(m => m.id));
		const byTime = new Map<string, UiMessage | null>();
		for (const old of this.state.messages) {
			if (old.timestamp === undefined || old.role !== "assistant") continue;
			const key = String(old.timestamp);
			byTime.set(key, byTime.has(key) ? null : old);
		}
		for (const m of messages) {
			const old = previous.get(m.id) ?? (m.role === "assistant" && byTime.get(String(m.timestamp)));
			if (old && !used.has(old.id) && (!old.entryId || old.entryId === m.entryId)) {
				m.id = old.id;
				used.add(m.id);
			}
			// Keep measured event times on this result across a history
			// refresh, never on a different turn reusing its call ID.
			if (old && m.role === "toolResult" && old.toolCallId === m.toolCallId && (!old.entryId || old.entryId === m.entryId)) {
				m.completedAt ??= old.completedAt;
				m.durationMs ??= old.durationMs;
			}
			this.outputUrl(m);
		}
		for (const [id, time] of this.toolTimes) if (time.completedAt !== undefined) this.toolTimes.delete(id);
		this.state.messages = messages;
		this.identity.count = messages.length;
		this.update(true);
	}
	async fork(entryId?: string, position: "at" | "before" = "at") {
		if (this.busy || this.identity.wiki || !this.runtime) throw Error("Session busy or unavailable for fork");
		const transport = this.runtime.transport;
		this.transitioning = true;
		try {
			// branch excludes the chosen user message. fork includes the entry,
			// extending an unfinished tool batch as directed by OMP.
			const { data } = await transport.request(position === "before" ? "branch" : "fork", { entryId });
			if (!isRecord(data) || data.cancelled !== false) throw Error("OMP cancelled the fork");
			try {
				const native = (await transport.request("get_state")).data;
				if (!isRecord(native) || typeof native.sessionId !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(native.sessionId) || native.sessionId === this.identity.id ||
					typeof native.sessionFile !== "string" || !existsSync(native.sessionFile) || dirname(realpathSync(native.sessionFile)) !== realpathSync(this.sessionDir)) throw Error("Invalid native fork destination");
				return {
					destination: { id: native.sessionId, file: native.sessionFile, storageId: this.identity.storageId ?? this.identity.id },
					editorText: typeof data.text === "string" ? data.text : undefined,
				};
			} finally {
				const restored = (await transport.request("open_session", { sessionId: this.identity.id, sessionDir: this.sessionDir })).data;
				if (!isRecord(restored) || restored.sessionId !== this.identity.id || restored.resumed !== true) {
					await this.runtime?.close(); this.runtime = undefined; this.state.omp!.ready = false;
					throw Error("Unable to rebind original OMP session");
				}
			}
		} finally { this.transitioning = false; }
	}
	private async refreshCatalogs() {
		const transport = this.runtime?.transport;
		if (!transport) return;
		const previous = this.commands;
		const [available] = await Promise.all([transport.request("get_available_commands"), this.refreshModels()]);
		// A newer available_commands_update must win over a late snapshot.
		if (this.runtime?.transport === transport && this.commands === previous) {
			this.commands = commands(isRecord(available.data) && available.data.commands);
		}
	}
	private catalogRevision = 0;
	async refreshModels() {
		const revision = ++this.catalogRevision;
		const transport = this.runtime?.transport;
		if (!transport) return;
		const [models, login] = await Promise.all([listOmpModels(transport), this.identity.wiki ? undefined : transport.request("get_login_providers")]);
		if (this.runtime?.transport !== transport || revision !== this.catalogRevision) return;
		this.models = models;
		this.accounts = isRecord(login?.data) && Array.isArray(login.data.providers) ? login.data.providers.flatMap(p =>
			isRecord(p) && typeof p.id === "string" && typeof p.name === "string" ? [{ provider: p.id, name: p.name, enabled: p.available !== false, loggedIn: p.authenticated === true }] : []) : [];
	}
	async changeAccount(msg: Extract<ClientMessage, { type: "login_provider" | "logout_provider" }>) {
		if (this.identity.wiki || this.busy || !this.active()) throw Error("OMP account unavailable");
		this.admissions++;
		try {
			if (msg.type === "login_provider") {
				if (!this.accounts.some(a => a.provider === msg.provider && a.enabled)) throw Error("OMP provider login unavailable");
				await this.command("login", { providerId: msg.provider });
			} else {
				if (!Number.isSafeInteger(msg.credentialId)) throw Error("Invalid OMP credential");
				const { data } = await this.command("logout", { providerId: msg.provider, credentialId: msg.credentialId });
				if (isRecord(data) && typeof data.signOutError === "string" && data.signOutError) {
					this.emit({ type: "notice", conversationId: this.identity.id, level: "warning", text: data.signOutError });
				}
			}
			await this.refreshModels();
		} finally { this.admissions--; }
	}
	async logoutAccounts(provider: string) {
		const { data } = await this.command("get_logout_accounts", { providerId: provider });
		if (!isRecord(data) || !Array.isArray(data.accounts)) throw Error("Invalid OMP account reply");
		return data.accounts.flatMap<Extract<ServerMessage, { type: "logout_accounts" }>["accounts"][number]>(a => {
			if (!isRecord(a) || typeof a.credentialId !== "number" || !Number.isSafeInteger(a.credentialId) || typeof a.provider !== "string"
				|| typeof a.label !== "string" || a.type !== "api_key" && a.type !== "oauth") return [];
			return [{ credentialId: a.credentialId, provider: a.provider, label: a.label, ...(typeof a.detail === "string" ? { detail: a.detail } : {}), type: a.type, active: a.active === true }];
		});
	}
	async refresh() {
		const transport = this.runtime?.transport;
		if (!transport) return;
		const revision = this.activityRevision, questionsAt = this.questionRevision, agentsAt = this.agentRevision;
		const [state, stats, agents, questions] = await Promise.all([transport.request("get_state"), transport.request("get_session_stats"),
			this.identity.wiki ? undefined : transport.request("get_subagents"), this.identity.wiki ? undefined : transport.request("get_btw_history")]);
		const data = state.data;
		if (this.runtime?.transport !== transport || !isRecord(data)) return;
		this.apply(data, revision === this.activityRevision); applyUsage(this.state, stats.data);
		const activity = this.state.omp!.activity!;
		if (agentsAt === this.agentRevision && isRecord(agents?.data) && Array.isArray(agents.data.subagents)) {
			const live = agents.data.subagents.filter(isRecord).map(raw => {
				const agent = nativeAgent(raw);
				return { ...activity.agents.find(p => p.id === agent.id), ...agent };
			});
			activity.agents = [...live, ...activity.agents.filter(p => !live.some(x => x.id === p.id) && ["completed","aborted","failed","error"].includes(p.status))].slice(0,100);
		}
		if (questionsAt === this.questionRevision && isRecord(questions?.data) && Array.isArray(questions.data.records)) {
			activity.questionCount = questions.data.records.length;
			activity.questions = questions.data.records.slice(0, 20).filter(isRecord).map(q => nativeQuestion(q));
		}
		this.update();
	}
	async activityAction(msg: Extract<ClientMessage, { type: "omp_activity" }>) {
		if (this.identity.wiki || !this.active()) throw Error("OMP activity unavailable");
		const a = this.state.omp!.activity!;
		const text = typeof msg.text === "string" && msg.text.trim().slice(0, 16000);
		switch (msg.action) {
			case "refresh": await this.refresh(); return;
			case "compact": await this.command("compact"); await Promise.all([this.refresh(), this.history()]); return;
			case "handoff":
				await this.command("handoff", text ? { customInstructions: text } : {});
				await Promise.all([this.refresh(), this.history()]);
				return;
			case "abort_retry": await this.command("abort_retry"); await this.refresh(); return;
			case "abort_bash": await this.command("abort_bash"); return;
			case "clear_context": await this.command("clear_context"); await Promise.all([this.refresh(), this.history()]); return;
			case "btw": {
				if (!text || (msg.text?.trim().length ?? 0) > 16000) throw Error("Enter a question up to 16000 characters");
				if (msg.id !== undefined && (typeof msg.id !== "string" || !msg.id || msg.id.length > 128)) throw Error("Invalid side topic");
				if (msg.inject !== undefined && typeof msg.inject !== "boolean") throw Error("Invalid draft request");
				// OMP validates recordId against this session's complete history,
				// including topics outside the current preview.
				await this.command("btw", { question: text, recordId: msg.id, inject: msg.inject === true });
				return;
			}
			case "btw_history": {
				const { data } = await this.command("get_btw_history");
				if (!isRecord(data) || !Array.isArray(data.records)) throw Error("Invalid OMP side history");
				if (this.active()) this.emit({ type: "omp_btw_history", conversationId: this.identity.id, requestId: msg.requestId, ...sideHistory(data.records, msg.id) });
				return;
			}
			case "btw_cancel":
				if (!a.questions.some(q => q.id === msg.id && q.status === "running")) throw Error("Side question unavailable");
				await this.command("btw_cancel", { recordId: msg.id }); return;
			case "steer": case "cancel": case "transcript": {
				const live = a.agents.find(x => x.id === msg.id);
				// Only a task recorded on this branch can identify a saved child.
				// A historical agent may be inspected but never steered or cancelled.
				const parent = msg.action === "transcript" && this.state.messages.findLast(m =>
					m.role === "toolResult" && m.toolName === "task" && m.toolCallId &&
					m.agents?.some(child => child.id === msg.id && child.parentToolCallId === m.toolCallId));
				const saved = parent && parent.agents?.find(child => child.id === msg.id);
				const agent = live ?? saved;
				if (!agent) throw Error("Unknown subagent");
				if (msg.action === "cancel") { await this.command("cancel_subagent", { subagentId: agent.id }); return; }
				if (msg.action === "steer") {
					if (!text) throw Error("Enter a steering message");
					await this.command("steer_subagent", { subagentId: agent.id, message: text }); return;
				}
				const generation = this.generation;
				const { data } = await this.command("get_subagent_messages", { subagentId: agent.id }).catch(error => {
					if (!/Unknown subagent|session file unavailable/i.test(String(error))) throw error;
					return { data: null };
				});
				let page;
				if (data === null) {
					if (saved && this.identity.file) page = await savedChildTranscript(this.sessionDir, this.identity.file, saved, msg.before);
				} else {
					if (!isRecord(data) || !Array.isArray(data.messages)) throw Error("Invalid OMP child transcript");
					page = childTranscript(data.messages, msg.before);
				}
				if (!this.active() || this.generation !== generation) return;
				if (!live && parent && !this.state.messages.some(m => m.id === parent.id && m.toolCallId === parent.toolCallId)) return;
				this.emit({ type: "omp_subagent_transcript", conversationId: this.identity.id,
					subagentId: agent.id, requestId: msg.requestId, ...(page || { messages: [], unavailable: true }) });
				return;
			}
			default: throw Error("Unknown OMP activity");
		}
	}
	async prediction(msg: Extract<ClientMessage, { type: "omp_prediction" }>) {
		if (this.identity.wiki || !this.active() || typeof msg.text !== "string" || msg.text.length > 16000 || !Number.isInteger(msg.cursor) || msg.cursor < 0 || msg.cursor > msg.text.length || typeof msg.requestId !== "string" || msg.requestId.length > 128) throw Error("Invalid composer prediction");
		const payload = { text: msg.text, cursor: msg.cursor };
		if (msg.feedback) {
			if (typeof msg.feedback.suggestion !== "string" || msg.feedback.suggestion.length > 4096 || typeof msg.feedback.accepted !== "boolean") throw Error("Invalid prediction feedback");
			await this.command("predict_word_feedback", { ...payload, ...msg.feedback }); return;
		}
		// OMP queues the newest draft while its engine starts and retires stale requests.
		try {
			const { data } = await this.command("predict_word", payload);
			if (isRecord(data) && typeof data.suffix === "string") this.emit({ type: "omp_prediction_result", conversationId: this.identity.id, requestId: msg.requestId, suffix: data.suffix.slice(0,4096) });
		} catch { /* An unavailable native prediction engine has no suggestion. */ }
	}
	async modelPicker(msg: Extract<ClientMessage, { type: "omp_model_picker" }>) {
		if (!this.active() || typeof msg.requestId !== "string" || !msg.requestId || msg.requestId.length > 128) throw Error("OMP model picker unavailable");
		const query = typeof msg.query === "string" ? msg.query.slice(0, 240) : undefined;
		const limit = typeof msg.limit === "number" && Number.isInteger(msg.limit) && msg.limit >= 1 && msg.limit <= 200 ? msg.limit : 50;
		const { data } = await this.command("get_model_picker", { ...(query !== undefined ? { query } : {}), limit });
		if (!isRecord(data) || !Array.isArray(data.rows)) throw Error("Invalid OMP model picker reply");
		const rows: OmpModelPickerRow[] = data.rows.flatMap<OmpModelPickerRow>(row => {
			if (!isRecord(row) || typeof row.provider !== "string" || typeof row.id !== "string" || typeof row.name !== "string") return [];
			const roles = Array.isArray(row.roles) ? row.roles.flatMap(r => isRecord(r) && typeof r.role === "string" && typeof r.label === "string" ? [{ role: r.role, label: r.label, ...(r.auto === true ? { auto: true } : {}) }] : []) : undefined;
			return [{
				provider: row.provider,
				id: row.id,
				name: row.name,
				...(typeof row.role === "string" ? { role: row.role } : {}),
				...(roles?.length ? { roles } : {}),
				...(Array.isArray(row.thinking) ? { thinking: strings(row.thinking) } : {}),
				...(typeof row.thinkingLevel === "string" ? { thinkingLevel: row.thinkingLevel } : {}),
				...(row.overContext === true ? { overContext: true } : {}),
				...(row.current === true ? { current: true } : {}),
			}];
		});
		this.emit({
			type: "omp_model_picker_result",
			conversationId: this.identity.id,
			requestId: msg.requestId,
			recent: typeof data.recent === "number" ? data.recent : 0,
			total: typeof data.total === "number" ? data.total : rows.length,
			rows,
		});
	}
	async goalAction(msg: Extract<ClientMessage, { type: "omp_goal" }>) {
		if (this.identity.wiki || !this.active()) throw Error("OMP goal mode unavailable");
		if (!["get", "create", "resume", "pause", "drop"].includes(msg.op)) throw Error("Invalid OMP goal action");
		const payload: Record<string, unknown> = { op: msg.op };
		if (msg.op === "create") {
			const objective = typeof msg.objective === "string" ? msg.objective.trim().slice(0, 4000) : "";
			if (!objective) throw Error("Enter a goal objective");
			payload.objective = objective;
			if (msg.tokenBudget !== undefined) {
				if (!Number.isInteger(msg.tokenBudget) || msg.tokenBudget <= 0 || msg.tokenBudget > 100_000_000) throw Error("Invalid token budget");
				payload.token_budget = msg.tokenBudget;
			}
		}
		const { data } = await this.command("goal", payload);
		if (isRecord(data)) {
			this.state.omp!.activity!.goal = data.goal === null ? null : nativeGoal(data.goal);
		}
		await this.refresh();
	}
	async setTodos(msg: Extract<ClientMessage, { type: "omp_set_todos" }>) {
		if (this.identity.wiki || !this.active()) throw Error("OMP todos unavailable");
		if (!Array.isArray(msg.phases) || msg.phases.length > 64) throw Error("Invalid todo phases");
		const validStatuses = new Set(["pending", "in_progress", "completed", "abandoned"]);
		const phases = msg.phases.map(phase => {
			if (!isRecord(phase) || typeof phase.name !== "string" || !Array.isArray(phase.tasks) || phase.tasks.length > 256) throw Error("Invalid todo phase");
			return {
				name: phase.name.trim().slice(0, 240) || "Tasks",
				tasks: phase.tasks.map(task => {
					if (!isRecord(task) || typeof task.content !== "string" || !task.content.trim() || typeof task.status !== "string" || !validStatuses.has(task.status)) throw Error("Invalid todo item");
					return { content: task.content.trim().slice(0, 2000), status: task.status };
				}),
			};
		});
		const { data } = await this.command("set_todos", { phases });
		if (isRecord(data) && Array.isArray(data.todoPhases)) {
			applyActivity(this.state.omp!.activity!, { ...data, hasPendingAsyncWork: this.state.omp!.activity!.pending, isCompacting: this.state.omp!.activity!.compacting });
		}
		this.update();
	}
	get allowsAudio() { return !!this.runtime && !!this.state.omp?.ready && !this.transitioning && !this.state.omp.tui && !this.identity.wiki && this.active(); }
	command(name: string, payload: Record<string, unknown> = {}) {
		if (this.transitioning) return Promise.reject(Error("OMP session transition in progress"));
		if (this.state.omp?.tui) return Promise.reject(Error("This conversation is open in OMP TUI"));
		if (!this.runtime) return Promise.reject(Error("OMP is unavailable. Configure a model in the OMP profile and reopen this conversation."));
		return this.runtime.transport.request(name, payload);
	}
	checkpoint() {
		const epoch = this.cancelEpoch;
		return () => { if (this.ended || this.cancelEpoch !== epoch) throw Error("Prompt cancelled before admission"); };
	}
	/** User Bash is a native operation, independent of project PTYs and model tool calls.
	 * Its RPC response means completion, so hold ownership through the history read. */
	async bash(command: string, excludeFromContext: boolean) {
		const info = this.state.omp!;
		if (this.identity.wiki || !this.active() || this.busy) throw Error("Wait for the conversation to settle");
		this.admissions++;
		info.bashRunning = true;
		this.update();
		try {
			await this.command("bash", { command, excludeFromContext });
			await Promise.all([this.history(), this.refresh()]);
		} finally {
			this.admissions--;
			delete info.bashRunning;
			this.update(true);
		}
	}
	async submit(message: string, images: { type: "image"; data: string; mimeType: string }[], queue: boolean, operation?: "resume" | "abort_and_prompt") {
		const check = this.checkpoint();
		this.admissions++;
		try {
			await this.open(); check();
			// Restricted Wiki input must never dispatch native local commands.
			if (this.identity.wiki && /^[!/]/.test(message.trimStart())) message = "User message:\n" + message;
			const settled = this.settledRevision;
			const frame = operation === "resume" ? await this.command("resume")
				: operation === "abort_and_prompt" ? await this.command("abort_and_prompt", { message, images })
				: await this.command("prompt", { message, images, streamingBehavior: queue ? "followUp" : "steer" });
			const local = isRecord(frame.data) && frame.data.agentInvoked === false;
			if (!local && settled === this.settledRevision) { this.activityRevision++; this.state.isStreaming = true; }
			if (local) void Promise.all([this.refresh(), this.history()]).catch(() => {});
			// The interrupted run may have settled while awaiting the new admission.
			// Never infer the replacement's final state from that earlier settlement.
			else if (operation) void this.refresh().catch(() => {});
			this.update();
			return local;
		} finally { this.admissions--; }
	}
	async abort() { this.cancelEpoch++; if (this.runtime) await this.command(this.state.omp?.bashRunning ? "abort_bash" : "abort"); }
	async tui(action: "open" | "input" | "resize" | "close" | "replay", data?: string, cols = 100, rows = 28) {
		const runtime = this.runtime, info = this.state.omp;
		if (this.identity.wiki || !runtime || !info) throw Error("OMP TUI unavailable");
		if (!Number.isInteger(cols) || cols < 2 || cols > 500 || !Number.isInteger(rows) || rows < 2 || rows > 300) throw Error("Invalid TUI dimensions");
		if (action === "input") { if (info.tui === "active" && typeof data === "string" && data.length <= 65536) runtime.tuiInput(data); return; }
		if (action === "resize") { if (info.tui === "active") runtime.tuiResize(cols, rows); return; }
		if (action === "close") { runtime.tuiExit(); return; }
		const conversationId = this.identity.id;
		if (action === "replay") { this.emit({ type: "omp_tui_output", conversationId, data: this.tuiBuffer, reset: true }); return; }
		if (action !== "open" || this.busy) throw Error("Wait for the OMP session to settle");
		this.tuiBuffer = ""; info.tui = "opening"; this.update();
		try {
			await runtime.handoff(cols, rows, chunk => {
				this.tuiBuffer = (this.tuiBuffer + chunk).slice(-256000);
				this.emit({ type: "omp_tui_output", conversationId, data: chunk });
			}, () => { this.clearDialogs(); this.remote?.close(); this.remote = undefined; info.tui = "active"; this.update(); });
			if (!this.ended) {
				this.deltaAssembler.clear();
				this.state.runSettings = undefined;
				this.remote ??= new OmpRemote(this.identity.owner, this.identity.id, this.emit, this.active, () => this.state.model?.vision === true);
				await this.subscribe();
				await this.refresh();
				await Promise.all([this.history(), this.refreshCatalogs()]);
			}
		} finally { delete info.tui; this.tuiBuffer = ""; this.update(true); }
	}

	async reload() {
		if (this.busy) throw Error("OMP session busy");
		this.cancelEpoch++; this.epoch++; this.clearDialogs(); this.deltaAssembler.clear();
		this.wiki?.close(); this.remote?.close();
		const runtime = this.runtime; this.runtime = undefined;
		this.state.omp!.ready = false;
		await runtime?.close();
		await this.open();
	}
	async close() {
		this.remote?.close(); this.wiki?.close(); this.audio.closed(); this.ended = true; this.cancelEpoch++; this.epoch++; this.deltaAssembler.clear();
		await this.opening?.catch(() => {}); this.clearDialogs();
		try { await this.runtime?.close(); } finally { this.runtime = undefined; }
	}
}
