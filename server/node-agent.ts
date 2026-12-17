import { NodeCommandApprovals } from "./node-command-policy.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./private-file.js";
import { openManagedSession } from "./omp/managed-session.js";
import { listOmpModels, readOmpHistory } from "./omp/history.js";
import { isRecord } from "./omp/framing.js";
import { projectMessage, projectModel, projectThinkingStatus } from "./omp/presentation.js";
import { OmpModelRequiredError, type OmpFrame } from "./omp/transport.js";
import type { SessionBinding } from "./omp/session.js";
import type { NodeAgentState, UiMessage } from "./protocol.js";

export interface NodeAgentOperations {
	command(command: string, timeout: number, signal?: AbortSignal, toolCallId?: string): Promise<{ output: string; terminalId: string; commandId: string; lines: number; durationMs: number }>;
	read(path: string, signal?: AbortSignal): Promise<string>;
	write(path: string, text: string, signal?: AbortSignal): Promise<void>;
}

const string = { type: "string" };
const specifications = [
	{ name: "remote_command", label: "SSH command", description: "Execute a command on the connected SSH node. Each command starts in the supplied remote working directory. Timeout is in seconds.", properties: { command: { ...string, minLength: 1, maxLength: 100000 }, timeout: { type: "integer", minimum: 1, maximum: 600 } }, required: ["command"] },
	{ name: "remote_read", label: "SSH read", description: "Read a UTF-8 file by absolute path on the connected node.", properties: { path: string }, required: ["path"] },
	{ name: "remote_write", label: "SSH write", description: "Replace a UTF-8 file on the connected node after user confirmation.", properties: { path: string, text: string }, required: ["path", "text"] },
];
const tools: SessionBinding["tools"] = specifications.map(({ name, label, description, properties, required }) => ({
	name, label, description, loadMode: "essential", parameters: { type: "object", properties, required, additionalProperties: false },
}));

export class NodeAgent {
	readonly id = randomUUID();
	private state: NodeAgentState;
	private readonly approvals = new NodeCommandApprovals(pending => this.set({ dialogs: pending.map(item => ({ id: item.id, method: "confirm", title: "请求执行 · 写入或未识别的操作", message: item.command })) }, true));
	private session?: Awaited<ReturnType<typeof openManagedSession>>;
	private creating?: Promise<void>;
	private closing?: Promise<void>;
	private timer?: ReturnType<typeof setTimeout>;
	private changing = false;
	private catalogDirty = false;
	private readonly calls = new Map<string, AbortController>();
	private serial = Promise.resolve();
	private readonly lifetime = new AbortController();
	constructor(private readonly sessionDir: string, cwd: string, private readonly operations: NodeAgentOperations, private readonly changed: (state: NodeAgentState) => void, private readonly dataDir?: string) {
		this.state = { id: this.id, cwd, phase: "starting", running: false, messages: [], tools: [], models: [], dialogs: [] };
	}
	get busy(): boolean { return this.state.phase !== "closed" && (this.state.phase === "starting" || this.state.running || this.changing); }
	snapshot(): NodeAgentState { return this.state; }
	async refresh() {
		if (this.catalogDirty && !this.busy) { await this.reloadModels(); return; }
		const session = this.session;
		if (!session || this.state.phase !== "ready") { this.changed(this.state); return; }
		const { data } = await session.transport.request("get_session_stats");
		if (!isRecord(data) || !isRecord(data.tokens) || session !== this.session) return;
		const { input, output, cacheRead, cacheWrite, total } = data.tokens;
		if (typeof input !== "number" || typeof output !== "number" || typeof cacheRead !== "number" || typeof cacheWrite !== "number" || typeof total !== "number" || typeof data.totalMessages !== "number" || typeof data.cost !== "number") return;
		const usage = isRecord(data.contextUsage) ? data.contextUsage : {};
		this.set({ stats: { totalMessages: data.totalMessages, cost: data.cost, tokens: { input, output, cacheRead, cacheWrite, total },
			contextUsage: { tokens: typeof usage.tokens === "number" ? usage.tokens : null, contextWindow: typeof usage.contextWindow === "number" ? usage.contextWindow : 0, percent: typeof usage.percent === "number" ? usage.percent : null } } }, true);
	}
	terminalCommand(command: NonNullable<NodeAgentState["terminalCommands"]>[number]) {
		this.set({ terminalCommands: [...(this.state.terminalCommands ?? []).filter(item => item.commandId !== command.commandId), command].slice(-200) }, true);
	}
	private set(patch: Partial<NodeAgentState>, immediate = false) {
		this.state = { ...this.state, ...patch };
		if (this.timer) { if (!immediate) return; clearTimeout(this.timer); this.timer = undefined; }
		if (immediate) this.changed(this.state);
		else this.timer = setTimeout(() => { this.timer = undefined; this.changed(this.state); }, 60);
	}
	private retain(messages: UiMessage[]): UiMessage[] {
		let bytes = 0, start = messages.length;
		while (start > 0 && messages.length - start < 200) {
			const size = Buffer.byteLength(JSON.stringify(messages[start - 1]));
			if (start < messages.length && bytes + size > 4 * 1024 * 1024) break;
			bytes += size; start--;
		}
		return messages.slice(start);
	}
	private async execute(frame: OmpFrame, signal: AbortSignal) {
		signal.throwIfAborted();
		const args = frame.arguments, spec = specifications.find(t => t.name === frame.toolName);
		if (!spec || !isRecord(args) || typeof frame.toolCallId !== "string" ||
			Object.keys(args).some(k => !Object.hasOwn(spec.properties, k))) throw Error("Invalid SSH tool request");
		if (spec.name === "remote_command") {
			const timeout = args.timeout ?? 120;
			if (typeof args.command !== "string" || !args.command.trim() || args.command.length > 100000 || typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 600) throw Error("Invalid SSH command");
			await this.approvals.request(args.command, signal);
			signal.throwIfAborted();
			const { output, ...details } = await this.operations.command(args.command, timeout, signal, frame.toolCallId);
			return { output, details };
		}
		if (typeof args.path !== "string" || !args.path.startsWith("/") || args.path.includes("\0")) throw Error("Invalid remote path");
		if (spec.name === "remote_read") return { output: await this.operations.read(args.path, signal) };
		if (typeof args.text !== "string" || Buffer.byteLength(args.text) > 524288) throw Error("Invalid remote file content");
		await this.approvals.request(`Write ${args.path}\n${args.text}`, signal, true);
		signal.throwIfAborted();
		await this.operations.write(args.path, args.text, signal);
		return { output: "文件已写入节点" };
	}
	private event(frame: OmpFrame, reply: (frame: OmpFrame) => void) {
		if (this.lifetime.signal.aborted) return;
		if (frame.type === "extension_ui_request") {
			reply({ type: "extension_ui_response", id: frame.id, cancelled: true }); return;
		}
		if (frame.type === "host_tool_cancel") { this.calls.get(String(frame.targetId))?.abort(); return; }
		if (frame.type === "host_tool_call" && typeof frame.id === "string") {
			const id = frame.id;
			if (this.calls.has(id)) return;
			const cancel = new AbortController();
			this.calls.set(id, cancel);
			const signal = AbortSignal.any([cancel.signal, this.lifetime.signal]);
			this.serial = this.serial.then(async () => {
				let output = "", details: unknown, isError = false;
				try { ({ output, details } = await this.execute(frame, signal)); }
				catch (error) { output = (error as Error).message; isError = true; }
				if (signal.aborted) return;
				reply({ type: "host_tool_result", id, isError, result: { content: [{ type: "text", text: output }], details } });
			}).catch(error => { if (!signal.aborted) this.set({ error: String(error) }); }).finally(() => { this.calls.delete(id); });
			return;
		}
		if (frame.type === "agent_start") this.set({ running: true });
		if (frame.type === "message_start" || frame.type === "message_update") {
			const message = projectMessage(frame.message, this.state.messages.length);
			if (message?.role === "assistant") this.set({ streamingMessage: message });
		}
		if (frame.type === "message_end") {
			const message = projectMessage(frame.message, this.state.messages.length);
			if (message) this.set({ messages: this.retain([...this.state.messages, message]), ...(message.role === "assistant" ? { streamingMessage: undefined } : {}), ...(message.stopReason === "error" ? { error: message.errorMessage } : {}) });
		}
		if (frame.type === "thinking_level_changed") {
			const level = String(frame.configured ?? frame.thinkingLevel ?? this.state.thinkingLevel ?? "off");
			this.set({ thinkingLevel: level, thinkingStatus: projectThinkingStatus({ configuredThinkingLevel: frame.configured ?? frame.thinkingLevel, thinkingLevel: frame.resolved ?? frame.thinkingLevel }) });
		}
		if (frame.type === "tool_execution_start" || frame.type === "tool_execution_end") {
			const id = String(frame.toolCallId);
			this.set({ tools: [...this.state.tools.filter(t => t.id !== id), { id, name: String(frame.toolName), running: frame.type === "tool_execution_start", isError: frame.isError === true }].slice(-256) });
		}
		if (frame.type === "session_settled") {
			this.set({ running: false, streamingMessage: undefined }, true);
			void this.refresh().catch(() => {});
		}
	}
	private identityFile() { return join(this.sessionDir, "omp-conversation.json"); }
	private async create(fresh: boolean, restoreModel?: SessionBinding["restoreModel"]) {
		mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
		const saved = !fresh && existsSync(this.identityFile()) ? JSON.parse(readFileSync(this.identityFile(), "utf8")) : undefined;
		const id = saved?.id ?? randomUUID();
		const sessionDir = join(this.sessionDir, id);
		const opened = await openManagedSession({
			entry: "ssh", owner: this.sessionDir, dataDir: this.dataDir ?? this.sessionDir, id, cwd: join(this.sessionDir, "workspace"), sessionDir,
			resume: !!(saved?.file && existsSync(saved.file)), restoreModel, tools, schemes: [],
			systemPrompt: `Assist the user on the one authorized SSH node. Remote working directory: ${JSON.stringify(this.state.cwd)}. Only use the supplied remote tools. Each command starts in that directory. Wait for per-operation confirmation for writes and state changes.`,
			onEvent: (event, reply) => this.event(event.frame, reply),
			onExit: error => { if (!this.closing) { this.set({ error: error.message }, true); if (this.session) void this.close(); } },
		});
		this.session = opened;
		try {
			this.lifetime.signal.throwIfAborted();
			const models = (await listOmpModels(opened.transport)).map(({ id, provider, name }) => ({ id, provider, name }));

			const state = opened.state;
			const messages = this.retain(await readOmpHistory(opened.transport));
			this.lifetime.signal.throwIfAborted();
			if (!isRecord(state)) throw Error("Invalid OMP state");
			const sessionFile = typeof state.sessionFile === "string" ? state.sessionFile : undefined;
			const model = projectModel(state.model);
			const selected = models.find(m => m.provider === model?.provider && m.id === model?.id);
			writeFileAtomic(this.identityFile(), JSON.stringify({ id, file: sessionFile }));
			this.set({ models, model: selected, phase: "ready", sessionId: id, sessionFile, messages, thinkingLevel: String(state.configuredThinkingLevel ?? state.thinkingLevel ?? "off"), thinkingStatus: projectThinkingStatus(state, model), running: false, error: undefined, tools: [], streamingMessage: undefined }, true);
		} catch (error) { await opened.close(); throw error; }
	}
	/** An already connected assistant keeps its identity, transcript and SSH
	 * authorization. A running turn picks up the catalog after session_settled. */
	async reloadModels() {
		if (this.closing || !this.session) return;
		this.catalogDirty = true;
		if (this.busy || this.creating || this.state.dialogs.length) return;
		this.catalogDirty = false;
		const current = this.state.model;
		const previous = this.session;
		this.session = undefined;
		this.set({ phase: "starting" }, true);
		this.creating = (async () => {
			await previous.close();
			this.lifetime.signal.throwIfAborted();
			await this.create(false, current && { provider: current.provider, modelId: current.id });
		})();
		try { await this.creating; }
		catch {
			if (!this.closing) this.set({ phase: "ready", model: undefined, models: [], error: "无法刷新 SSH 助手模型" }, true);
		} finally { this.creating = undefined; }
	}
	async start() {
		// A missing profile leaves the SSH connection ready without an OMP session.
		// Retrying after setup must never replace a live or in-flight session.
		if (this.session || this.creating || this.changing || this.closing) return;
		if (this.state.phase === "ready") this.set({ phase: "starting", error: undefined }, true);
		this.creating = this.create(false);
		try { await this.creating; }
		catch (error) {
			if (error instanceof OmpModelRequiredError && !this.lifetime.signal.aborted) { this.set({ phase: "ready", error: "请先配置 SSH 助手的 OMP 模型" }, true); return; }
			if (!this.lifetime.signal.aborted) this.set({ phase: "closed", error: String(error) }, true);
			throw error;
		} finally { this.creating = undefined; }
	}
	close(): Promise<void> {
		if (this.closing) return this.closing;
		this.lifetime.abort(); this.approvals.reset();
		this.set({ phase: "closed", running: false, dialogs: [], streamingMessage: undefined }, true);
		this.closing = (async () => {
			await this.creating?.catch(() => {});
			try { await this.session?.transport.request("abort"); } catch { /* worker already exited */ }
			try { await this.session?.close(); } finally { this.session = undefined; clearTimeout(this.timer); }
		})();
		return this.closing;
	}
	private ready() {
		if (this.state.phase !== "ready" || this.changing || !this.session) throw Error("节点 OMP 会话尚未就绪");
		return this.session.transport;
	}
	async prompt(text: string, queue?: "steer" | "followUp") {
		const transport = this.ready();
		if (typeof text !== "string" || !text.trim() || text.length > 200000) throw Error("消息无效");
		if (!this.state.model) throw Error("请先配置 SSH 助手的 OMP 模型");
		if (this.state.running && !queue) throw Error("节点 Agent 正在处理请求");
		this.set({ running: true, error: undefined }, true);
		try {
			// Keep SSH input on the model path; native slash/bang commands belong to the unrestricted client.
			const message = /^[!/]/.test(text.trimStart()) ? `User message:\n${text}` : text;
			await transport.request("prompt", { message, streamingBehavior: queue });
		} catch (error) {
			const state = (await transport.request("get_state")).data;
			if (isRecord(state)) this.set({ running: !state.isSettled }, true);
			throw error;
		}
	}
	async abort() { this.approvals.reset(); await this.ready().request("abort"); }
	async newSession() {
		this.ready(); if (this.busy) throw Error("请先停止当前任务");
		this.changing = true;
		try {
			this.approvals.reset();
			await this.session!.close(); this.session = undefined;
			this.set({ terminalCommands: [] });
			this.creating = this.create(true); await this.creating;
		} finally { this.changing = false; this.creating = undefined; }
	}
	async model(provider: string, modelId: string) {
		const transport = this.ready();
		if (this.busy) throw Error("请先停止当前任务");
		const model = this.state.models.find(m => m.id === modelId && m.provider === provider);
		if (!model) throw Error("节点模型不可用");
		this.changing = true;
		try {
			await transport.request("set_model", { provider, modelId });
			const { data } = await transport.request("get_state");
			if (!isRecord(data) || data.sessionId !== this.state.sessionId) throw Error("SSH OMP session changed");
			const current = projectModel(data.model);
			this.set({
				model: this.state.models.find(m => m.provider === current?.provider && m.id === current.id),
				thinkingLevel: String(data.configuredThinkingLevel ?? data.thinkingLevel ?? "off"),
				thinkingStatus: projectThinkingStatus(data, current),
			}, true);
		} finally { this.changing = false; }
	}
	dialog(id: string, response: { cancelled?: boolean; value?: string; confirmed?: boolean; remember?: boolean }) {
		this.approvals.respond(id, response.confirmed === true && !response.cancelled, response.remember);
	}
}
