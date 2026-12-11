import { activityEvent, applyActivity, applyUsage, initialActivity, nativeAgent, nativeQuestion } from "./activity.js";
import { projectRootKey } from "../terminal-registry.js";
import { OmpExtensionUi } from "./extension-ui.js";
import { OmpRemote } from "./remote.js";
import { WikiCapabilities } from "./wiki.js";
import type { WikiService } from "../wiki-service.js";
import { ompVersion } from "#omp-runtime";
import { homedir } from "node:os";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ModelAccount, ClientMessage, UiState, ServerMessage, SlashCommandInfo } from "../protocol.js";
import { openManagedSession } from "./managed-session.js";
import { readOmpHistory, listOmpModels } from "./history.js";
import { isRecord } from "./framing.js";
import { projectMessage, projectModel, type OmpModel } from "./presentation.js";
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
	private ui = new OmpExtensionUi(event => this.emit(event));
	private uiConnection?: { generation: string; reply: (frame: OmpFrame) => void };
	private deadlines = new Map<string, NodeJS.Timeout>();

	constructor(readonly identity: ChatIdentity, private dataDir: string, private emit: Emit, private update: (save?: boolean) => void, private wikiService: WikiService, private active: () => boolean) {
		const { id, cwd, owner } = identity;
		this.state = { clientId: owner, cwd, workspaceId: projectRootKey(cwd) ?? cwd, conversationId: id, sessionId: id, sessionFile: identity.file,
			wiki: !!identity.wiki, omp: { activity: initialActivity(), desktopAudio: !identity.wiki && !!process.send && process.env.PI_WEB_DESKTOP_CLIENT_ID === owner, version: ompVersion, profile: join(identity.wiki ? join(dataDir, "omp", "profiles", "wiki") : process.env.PI_WEB_OMP_HOME || homedir(), ".omp", "agent"), ready: false },
			rev: 0, version: 0, cwdEvents: [], messages: [], streamingMessage: null, isStreaming: false,
			model: null, thinkingLevel: "off", availableThinkingLevels: [], queue: { steering: [], followUp: [] }, tools: [],
			stats: { totalMessages: 0, cost: 0, tokens: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 }, contextUsage: { tokens: null, contextWindow: 0, percent: null } } };
	}
	get running() { return !!this.audioCapture || !!this.state.omp?.tui || this.transitioning || this.admissions > 0 || this.state.isStreaming; }
	get busy() { return this.running || !!this.opening; }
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
		const started = performance.now();
		const { id, owner, cwd, file } = this.identity;
		if (file && !existsSync(file) && this.identity.count) throw Error("Saved OMP transcript unavailable");
		try {
			const wiki = this.identity.wiki ? new WikiCapabilities(this.wikiService, cwd, id) : undefined;
			this.wiki = wiki;
			if (!wiki) this.remote = new OmpRemote(owner, id, this.emit, this.active, () => this.state.model?.vision === true);
			const runtime = await openManagedSession({ id, cwd: wiki ? join(this.dataDir, "omp", "wiki-workspaces", id) : cwd, workspace: cwd, owner: wiki ? cwd : owner, entry: wiki ? "wiki" : "chat", dataDir: this.dataDir,
				systemPrompt: wiki ? "Assist the user in their Wiki library. Read and search documents using the registered Wiki tools. Only change a document when the user requests it. For updates, read its current version before writing." : undefined,
				sessionDir: this.sessionDir, askDialog: true, resume: !!file && existsSync(file), tools: wiki?.tools ?? this.remote!.tools, schemes: wiki?.schemes ?? [],
				onEvent: (ev, reply) => { if (!this.ended && generation === this.epoch && !wiki?.handle(ev.frame, reply) && !this.remote?.handle(ev.frame, reply)) this.event(ev, reply); },
				onExit: error => {
					if (generation !== this.epoch || this.ended) return;
					wiki?.close(); this.remote?.close(); this.state.omp!.ready = false; this.state.isStreaming = false; this.state.streamingMessage = null; this.state.errorMessage = error.message;
					this.audioCapture = undefined; this.clearDialogs();
					const active = this.runtime; this.runtime = undefined;
					void active?.close().catch(() => {}); this.update(true);
				},
			});
			this.runtime = runtime;
			this.state.omp!.executable = runtime.executable;
			this.apply(runtime.state);
			if (!wiki) await runtime.transport.request("set_subagent_subscription", { level: "progress" });
			await this.refresh();
			const [history, , available] = await Promise.all([readOmpHistory(runtime.transport), this.refreshModels(), runtime.transport.request("get_available_commands")]);
			history.forEach(m => this.outputUrl(m));
			this.state.messages = history;
			this.commands = commands(isRecord(available.data) && available.data.commands);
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
	private historyRevision = 0;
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
	private apply(data: Record<string, unknown>, currentActivity = true) {
		this.state.omp!.permissions = this.remote?.permissions;
		if (data.sessionId !== this.identity.id) throw Error("OMP changed the bound session");
		if (typeof data.sessionFile === "string") this.identity.file = this.state.sessionFile = data.sessionFile;
		this.state.model = projectModel(data.model) ?? null;
		this.state.thinkingLevel = String(data.configuredThinkingLevel ?? data.thinkingLevel ?? "off");
		this.state.availableThinkingLevels = strings(data.thinkingLevels);
		this.state.tools = Array.isArray(data.dumpTools) ? data.dumpTools.flatMap(t => isRecord(t) && typeof t.name === "string" ? [t.name] : []) : [];
		if (currentActivity) {
			applyActivity(this.state.omp!.activity!, data);
			this.state.isStreaming = data.isSettled !== true;
		}
		if (typeof data.autoCompactionEnabled === "boolean") this.state.runSettings = { ...this.state.runSettings, autoCompaction: data.autoCompactionEnabled };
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
		if (type.startsWith("live_") || type.startsWith("dictation_")) {
			const capture = this.audioCapture;
			if (!capture || !type.startsWith(capture.mode + "_") || capture.mode === "dictation" && frame.captureId !== capture.id) return;
			this.emit({ type: "omp_audio_event", conversationId, captureId: capture.id, event: type,
				text: typeof frame.text === "string" ? frame.text.slice(0, 32000) : "", phase: String(frame.phase ?? frame.state ?? ""),
				error: typeof frame.error === "string" ? frame.error.slice(0, 2000) : undefined });
			if (type.endsWith("_end")) this.audioCapture = undefined;
			return;
		}
		activityEvent(this.state.omp!.activity!, type, frame);
		if (type === "agent_start" || type === "session_settled" || type === "prompt_result") this.activityRevision++;
		if (type === "prompt_result") {
			this.state.isStreaming = frame.sessionSettled !== true;
			// Only get_state distinguishes a background job from queued or admitted work.
			if (this.state.isStreaming) void this.refresh().catch(() => {});
			if (frame.status === "error" && isRecord(frame.error)) this.state.errorMessage = String(frame.error.message ?? "OMP request failed").slice(0,8000);
		}
		if (type === "tool_execution_update" || type === "tool_stream_update") {
			const partial = frame.partialResult;
			const output = isRecord(partial) && Array.isArray(partial.content) ? partial.content.flatMap(b => isRecord(b) && typeof b.text === "string" ? [b.text] : []).join("\n") : typeof frame.update === "string" ? frame.update : frame.update !== undefined ? JSON.stringify(frame.update) : frame.delta ?? frame.text ?? frame.output;
			if (typeof output === "string" && typeof frame.toolCallId === "string") this.emit({ type: "tool_delta", conversationId, seq: ++this.deltaSequence, toolCallId: frame.toolCallId, toolName: String(frame.toolName ?? ""), delta: output.slice(-64000), replace: true });
		}
		if (type === "agent_start") { this.historyRevision++; this.state.isStreaming = true; }
		if (type === "message_start" || type === "message_update" || type === "message_end") {
			const m = projectMessage(frame.message, this.state.messages.length);
			if (m) this.outputUrl(m);
			if (type === "message_end") {
				this.historyRevision++;
				if (m) {
					this.state.messages.push(m); this.identity.count = this.state.messages.length;
					if (m.role === "user" && !this.identity.title) this.identity.title = m.content.flatMap(b => b.type === "text" ? [b.text] : []).join(" ").trim().slice(0, 96);
					if (m.stopReason === "error") this.state.errorMessage = m.errorMessage;
				}
				this.state.streamingMessage = null;
			} else if (m?.role === "assistant") {
				this.state.streamingMessage = m;
				const event = frame.assistantMessageEvent;
				if (type === "message_update" && isRecord(event) && ["text_delta","thinking_delta"].includes(String(event.type)) && typeof event.delta === "string")
					this.emit({ type: "message_delta", conversationId, seq: ++this.deltaSequence, messageId: m.id, usage: null, assistantMessageEvent: { type: String(event.type), contentIndex: typeof event.contentIndex === "number" ? event.contentIndex : undefined, delta: event.delta } });
			}
		}
		if (type === "queue_update") this.state.queue = { steering: strings(frame.steering), followUp: strings(frame.followUp) };
		if (type === "tool_execution_start" || type === "tool_execution_end") this.emit({ type: "tool_status", conversationId, toolCallId: String(frame.toolCallId), toolName: String(frame.toolName), running: type === "tool_execution_start", isError: frame.isError === true, argumentsText: isRecord(frame.args) ? JSON.stringify(frame.args).slice(0,64000) : undefined, parentToolCallId: typeof frame.parentToolCallId === "string" ? frame.parentToolCallId : undefined });
		if (type === "notice" || type === "command_output" || type === "extension_error") this.emit({ type: "notice", conversationId, level: type === "extension_error" || frame.level === "error" ? "error" : "info", text: String(frame.message ?? frame.text ?? frame.error ?? frame.output ?? type).slice(0, 64000) });
		if (type === "available_commands_update") this.commands = commands(frame.commands);
		if (type === "session_settled") { this.settledRevision++; this.wiki?.revokeSource(); this.state.isStreaming = false; this.state.streamingMessage = null; void Promise.all([this.refresh(), this.history()]).catch(() => {}); }
		this.update(type === "session_settled");
	}
	private outputUrl(message: UiState["messages"][number]) {
		if (message.role === "toolResult" && message.toolCallId && message.content.some(b => b.type === "text")) {
			message.toolOutputUrl = "/api/tool-output?" + new URLSearchParams({ clientId: this.identity.owner, conversationId: this.identity.id, toolCallId: message.toolCallId });
		}
	}
	async history() {
		const runtime = this.runtime;
		if (!runtime) throw Error("OMP unavailable");
		const revision = ++this.historyRevision;
		const messages = await readOmpHistory(runtime.transport);
		if (runtime === this.runtime && revision === this.historyRevision) { messages.forEach(m => this.outputUrl(m)); this.state.messages = messages; this.identity.count = messages.length; this.update(true); }
	}
	async fork(entryId?: string) {
		if (this.busy || this.identity.wiki || !this.runtime) throw Error("Session busy or unavailable for fork");
		const transport = this.runtime.transport;
		this.transitioning = true;
		try {
			const { data } = await transport.request("fork", { entryId });
			if (!isRecord(data) || data.cancelled !== false) throw Error("OMP cancelled the fork");
			try {
				const native = (await transport.request("get_state")).data;
				if (!isRecord(native) || typeof native.sessionId !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(native.sessionId) || native.sessionId === this.identity.id ||
					typeof native.sessionFile !== "string" || !existsSync(native.sessionFile) || dirname(realpathSync(native.sessionFile)) !== realpathSync(this.sessionDir)) throw Error("Invalid native fork destination");
				return { id: native.sessionId, file: native.sessionFile, storageId: this.identity.storageId ?? this.identity.id };
			} finally {
				const restored = (await transport.request("open_session", { sessionId: this.identity.id, sessionDir: this.sessionDir })).data;
				if (!isRecord(restored) || restored.sessionId !== this.identity.id || restored.resumed !== true) {
					await this.runtime?.close(); this.runtime = undefined; this.state.omp!.ready = false;
					throw Error("Unable to rebind original OMP session");
				}
			}
		} finally { this.transitioning = false; }
	}
	async refreshModels() {
		const transport = this.runtime?.transport;
		if (!transport) return;
		const [models, login] = await Promise.all([listOmpModels(transport), this.identity.wiki ? undefined : transport.request("get_login_providers")]);
		if (this.runtime?.transport !== transport) return;
		this.models = models;
		this.accounts = isRecord(login?.data) && Array.isArray(login.data.providers) ? login.data.providers.flatMap(p =>
			isRecord(p) && typeof p.id === "string" && typeof p.name === "string" ? [{ provider: p.id, name: p.name, enabled: p.available !== false, loggedIn: p.authenticated === true, replaceKey: false }] : []) : [];
	}
	async refresh() {
		const transport = this.runtime?.transport;
		if (!transport) return;
		const revision = this.activityRevision;
		const [state, stats, agents, questions] = await Promise.all([transport.request("get_state"), transport.request("get_session_stats"),
			this.identity.wiki ? undefined : transport.request("get_subagents"), this.identity.wiki ? undefined : transport.request("get_btw_history")]);
		const data = state.data;
		if (this.runtime?.transport !== transport || !isRecord(data)) return;
		this.apply(data, revision === this.activityRevision); applyUsage(this.state, stats.data);
		const activity = this.state.omp!.activity!;
		if (isRecord(agents?.data) && Array.isArray(agents.data.subagents)) {
			const live = agents.data.subagents.filter(isRecord).map(nativeAgent);
			activity.agents = [...live, ...activity.agents.filter(p => !live.some(x => x.id === p.id) && ["completed","aborted","failed","error"].includes(p.status))].slice(0,100);
		}
		if (isRecord(questions?.data) && Array.isArray(questions.data.records)) activity.questions = questions.data.records.slice(0,20).filter(isRecord).map(nativeQuestion);
		this.update();
	}
	async activityAction(msg: Extract<ClientMessage, { type: "omp_activity" }>) {
		if (this.identity.wiki || !this.active()) throw Error("OMP activity unavailable");
		const a = this.state.omp!.activity!;
		const text = typeof msg.text === "string" && msg.text.trim().slice(0, 16000);
		switch (msg.action) {
			case "refresh": await this.refresh(); return;
			case "compact": await this.command("compact"); return;
			case "btw": if (!text) throw Error("Enter a question"); await this.command("btw", { question: text }); return;
			case "btw_cancel":
				if (!a.questions.some(q => q.id === msg.id && q.status === "running")) throw Error("Side question unavailable");
				await this.command("btw_cancel", { recordId: msg.id }); return;
			case "steer": case "cancel": case "transcript": {
				const agent = a.agents.find(x => x.id === msg.id);
				if (!agent) throw Error("Unknown subagent");
				if (msg.action === "cancel") { await this.command("cancel_subagent", { subagentId: agent.id }); return; }
				if (msg.action === "steer") {
					if (!text) throw Error("Enter a steering message");
					await this.command("steer_subagent", { subagentId: agent.id, message: text }); return;
				}
				const { data } = await this.command("get_subagent_messages", { subagentId: agent.id });
				if (isRecord(data) && Array.isArray(data.messages)) this.emit({ type: "omp_subagent_transcript", conversationId: this.identity.id, subagentId: agent.id, messages: data.messages.slice(-50).flatMap((m, i) => {
					const projected = projectMessage(m, i);
					return projected ? [{ ...projected, content: projected.content.flatMap(b => b.type === "text" && typeof b.text === "string" ? [{ type: "text" as const, text: b.text.slice(0, 8000) }] : []) }] : [];
				}) });
				return;
			}
			default: throw Error("Unknown OMP activity");
		}
	}
	private predicting = false;
	async prediction(msg: Extract<ClientMessage, { type: "omp_prediction" }>) {
		if (this.identity.wiki || !this.active() || typeof msg.text !== "string" || msg.text.length > 16000 || !Number.isInteger(msg.cursor) || msg.cursor < 0 || msg.cursor > msg.text.length || typeof msg.requestId !== "string" || msg.requestId.length > 128) throw Error("Invalid composer prediction");
		const payload = { text: msg.text, cursor: msg.cursor };
		if (msg.feedback) {
			if (typeof msg.feedback.suggestion !== "string" || msg.feedback.suggestion.length > 4096 || typeof msg.feedback.accepted !== "boolean") throw Error("Invalid prediction feedback");
			await this.command("predict_word_feedback", { ...payload, ...msg.feedback }); return;
		}
		if (this.predicting) return;
		this.predicting = true;
		try {
			const { data } = await this.command("predict_word", payload);
			if (isRecord(data) && typeof data.suffix === "string") this.emit({ type: "omp_prediction_result", conversationId: this.identity.id, requestId: msg.requestId, suffix: data.suffix.slice(0,4096) });
		} catch { /* An unavailable native prediction engine has no suggestion. */ } finally { this.predicting = false; }
	}
	private audioCapture?: { id: string; mode: "live" | "dictation" };
	async audio(msg: Extract<ClientMessage, { type: "omp_audio" }>) {
		if (!this.state.omp?.desktopAudio || !this.active() || !["live_start","live_stop","dictation_start","dictation_stop"].includes(msg.action) || typeof msg.captureId !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(msg.captureId)) throw Error("Desktop audio unavailable");
		const mode = msg.action.startsWith("live") ? "live" : "dictation";
		if (msg.action.endsWith("_stop")) {
			if (this.audioCapture?.mode !== mode || this.audioCapture.id !== msg.captureId) throw Error("Audio session changed");
			await this.command(msg.action); return;
		}
		if (this.audioCapture) throw Error("Audio capture already active");
		this.audioCapture = { id: msg.captureId, mode };
		try { await this.command(msg.action, mode === "dictation" ? { captureId: msg.captureId } : {}); }
		catch (error) {
			if (this.audioCapture?.id === msg.captureId) {
				this.audioCapture = undefined;
				this.emit({ type: "omp_audio_event", conversationId: this.identity.id, captureId: msg.captureId, event: mode + "_end", text: "", error: (error as Error).message });
			}
			throw error;
		}
	}
	stopAudio() {
		const capture = this.audioCapture;
		if (capture) void this.command(capture.mode + "_stop").catch(() => {});
	}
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
	async submit(message: string, images: { type: "image"; data: string; mimeType: string }[], queue: boolean) {
		const check = this.checkpoint();
		this.admissions++;
		try {
			await this.open(); check();
			// Restricted Wiki input must never dispatch native local commands.
			if (this.identity.wiki && /^[!/]/.test(message.trimStart())) message = "User message:\n" + message;
			const settled = this.settledRevision;
			const frame = await this.command("prompt", { message, images, streamingBehavior: queue ? "followUp" : "steer" });
			const local = isRecord(frame.data) && frame.data.agentInvoked === false;
			if (!local && settled === this.settledRevision) { this.activityRevision++; this.state.isStreaming = true; }
			this.update();
			return local;
		} finally { this.admissions--; }
	}
	async abort() { this.cancelEpoch++; if (this.runtime) await this.command("abort"); }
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
				this.remote ??= new OmpRemote(this.identity.owner, this.identity.id, this.emit, this.active, () => this.state.model?.vision === true);
				await runtime.transport.request("set_subagent_subscription", { level: "progress" });
				await this.refresh(); await this.history();
			}
		} finally { delete info.tui; this.tuiBuffer = ""; this.update(true); }
	}

	async reload() {
		if (this.busy) throw Error("OMP session busy");
		this.cancelEpoch++; this.epoch++; this.clearDialogs();
		this.wiki?.close(); this.remote?.close();
		const runtime = this.runtime; this.runtime = undefined;
		this.state.omp!.ready = false;
		await runtime?.close();
		await this.open();
	}
	async close() {
		this.remote?.close(); this.wiki?.close(); this.ended = true; this.cancelEpoch++; this.epoch++;
		await this.opening?.catch(() => {}); this.clearDialogs();
		try { await this.runtime?.close(); } finally { this.runtime = undefined; }
	}
}
