import { NodeCommandApprovals } from "./node-command-policy.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./private-file.js";
import { ManagedSession } from "./pi/managed-session.js";
import { applyDelta, assistantPaths, assistantPrompt } from "./pi/assistant.js";
import { loadModels } from "./pi/models.js";
import { piPath, validSessionId } from "./pi/session-file.js";
import { answer, type HostTool } from "./pi/host-tools.js";
import { describeError, type PiEvent, type Selection, type WorkerState } from "./pi/ipc.js";
import { sharedTelemetry } from "./pi/request-telemetry-store.js";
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
const tools: HostTool[] = specifications.map(({ name, label, description, properties, required }) => ({
	name, label, description, parameters: { type: "object", properties, required, additionalProperties: false },
}));

export class NodeAgent {
	readonly id = randomUUID();
	private state: NodeAgentState;
	private readonly approvals = new NodeCommandApprovals(pending => this.set({ dialogs: pending.map(item => ({ id: item.id, method: "confirm", title: "请求执行 · 写入或未识别的操作", message: item.command })) }, true));
	private session?: ManagedSession;
	private creating?: Promise<void>;
	private closing?: Promise<void>;
	private timer?: ReturnType<typeof setTimeout>;
	private changing = false;
	private catalogDirty = false;
	private serial = Promise.resolve();
	private readonly lifetime = new AbortController();
	constructor(private readonly sessionDir: string, cwd: string, private readonly operations: NodeAgentOperations, private readonly changed: (state: NodeAgentState) => void, private readonly dataDir: string, private readonly clientId: string) {
		this.state = { id: this.id, cwd, phase: "starting", running: false, messages: [], tools: [], models: [], dialogs: [] };
	}
	get busy(): boolean { return this.state.phase !== "closed" && (this.state.phase === "starting" || this.state.running || this.changing); }
	snapshot(): NodeAgentState { return this.state; }
	async refresh() {
		if (this.catalogDirty && !this.busy) { await this.reloadModels(); return; }
		const session = this.session;
		if (!session || this.state.phase !== "ready") { this.changed(this.state); return; }
		await session.request({ kind: "refresh" });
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
	private async execute(name: string, toolCallId: string, args: Record<string, unknown>, signal: AbortSignal) {
		signal.throwIfAborted();
		if (name === "remote_command") {
			const timeout = args.timeout ?? 120;
			if (typeof args.command !== "string" || !args.command.trim() || args.command.length > 100000 || typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 600) throw Error("Invalid SSH command");
			await this.approvals.request(args.command, signal);
			signal.throwIfAborted();
			const { output, ...details } = await this.operations.command(args.command, timeout, signal, toolCallId);
			return answer(output, details);
		}
		if (typeof args.path !== "string" || !args.path.startsWith("/") || args.path.includes("\0")) throw Error("Invalid remote path");
		if (name === "remote_read") return answer(await this.operations.read(args.path, signal));
		if (typeof args.text !== "string" || Buffer.byteLength(args.text) > 524288) throw Error("Invalid remote file content");
		await this.approvals.request(`Write ${args.path}\n${args.text}`, signal, true);
		signal.throwIfAborted();
		await this.operations.write(args.path, args.text, signal);
		return answer("文件已写入节点");
	}
	private sync(state: WorkerState) {
		if (state.sessionId !== this.state.sessionId || this.lifetime.signal.aborted) return;
		const last = state.messages?.at(-1);
		this.set({
			running: !state.idle, streamingMessage: state.streamingMessage ?? undefined, stats: state.stats,
			thinkingLevel: state.thinkingLevel, thinkingStatus: { mode: "level", level: state.thinkingLevel },
			...(state.messages && { messages: this.retain(state.messages) }),
			...(last?.stopReason === "error" && { error: last.errorMessage }),
		}, state.idle);
		if (state.idle && this.catalogDirty) void this.reloadModels();
	}

	private event(event: PiEvent) {
		if (this.lifetime.signal.aborted) return;
		switch (event.type) {
			case "state": this.sync(event.state); break;
			case "delta": this.set({ streamingMessage: applyDelta(this.state.streamingMessage, event) }); break;
			case "tool_status": {
				const { toolCallId: id, toolName: name, running = false, isError } = event;
				this.set({ tools: [...this.state.tools.filter(t => t.id !== id), { id, name, running, isError }].slice(-256) });
				break;
			}
			case "notice": this.set({ notice: event.message }); break;
			case "auto_retry_start": {
				const seconds = Math.max(1, Math.round(event.delayMs / 1000));
				this.set({ notice: `Retrying (${event.attempt}/${event.maxAttempts}, ${seconds}s): ${event.errorMessage}` });
				break;
			}
			case "auto_retry_end":
				if (!event.success && event.finalError) this.set({ error: `Auto-retry failed: ${event.finalError}` }, true);
				break;
			case "compaction_end":
				if (event.errorMessage) this.set({ error: `Compaction failed (${event.reason}): ${event.errorMessage}` }, true);
				break;
			case "summarization_retry_scheduled": {
				const seconds = Math.max(1, Math.round(event.delayMs / 1000));
				this.set({ notice: `Retrying summary (${event.attempt}/${event.maxAttempts}, ${seconds}s): ${event.errorMessage}` });
				break;
			}
			case "error": this.set({ error: event.message }, true); break;
			case "request_telemetry":
				if (this.state.sessionId && this.session) {
					sharedTelemetry(this.dataDir).ingest(
						{ sessionId: this.state.sessionId, runtimeId: this.session.runtimeId, entryType: "ssh" },
						event.record,
					);
				}
				break;
			case "external_change": this.set({ error: "SSH 助手对话已在外部更改，请重新连接" }, true); break;
		}
	}

	private identityFile() { return piPath(join(this.sessionDir, "conversation.json"), this.dataDir); }

	private async create(fresh: boolean, choice?: Selection) {
		mkdirSync(piPath(this.sessionDir, this.dataDir), { recursive: true, mode: 0o700 });
		const saved = !fresh && existsSync(this.identityFile()) ? JSON.parse(readFileSync(this.identityFile(), "utf8")) : undefined;
		const id = saved?.id ?? randomUUID();
		if (!validSessionId(id)) throw Error("Invalid SSH session identity");
		const { work } = assistantPaths(this.dataDir, "ssh", this.clientId, id);
		const selection: Selection | undefined = choice ?? saved?.model;
		const catalog = await loadModels(work, selection);
		this.lifetime.signal.throwIfAborted();
		const models = catalog.models.map(({ id, provider, name }) => ({ id, provider, name }));
		const selected = selection ? models.find(m => m.provider === selection.provider && m.id === selection.modelId) : catalog.model;
		if (!selected) {
			this.set({ phase: "ready", models, model: undefined, error: "请先配置 SSH 助手的 Pi 模型" }, true);
			return;
		}
		const model = { provider: selected.provider, modelId: selected.id, thinkingLevel: catalog.level };
		const file = saved?.file && existsSync(piPath(saved.file, this.dataDir)) ? saved.file : undefined;
		let live: ManagedSession | undefined;
		const opened = await ManagedSession.open({
			id, entry: "ssh", clientId: this.clientId, cwd: work, dataDir: this.dataDir, model, file,
			bridge: {
				tools,
				instructions: `Assist the user on the one authorized SSH node. Remote working directory: ${JSON.stringify(this.state.cwd)}. Only use the supplied remote tools. Each command starts in that directory. Wait for per-operation confirmation for writes and state changes.`,
				execute: (name, call, args, who, abort) => {
					const signal = AbortSignal.any([abort, this.lifetime.signal]);
					const result = this.serial.then(() => {
						if (!live || live !== this.session || live.runtimeId !== who.runtimeId || who.sessionId !== id ||
							who.clientId !== this.clientId || who.workspace !== work || who.entryType !== "ssh") throw Error("SSH authorization expired");
						return this.execute(name, call, args, signal);
					});
					this.serial = result.then(() => {}, () => {});
					return result;
				},
			},
			onEvent: event => { if (live && this.session === live) this.event(event); },
			onExit: error => {
				if (!live || this.session !== live) return;
				sharedTelemetry(this.dataDir).markOrphaned(id, live.runtimeId, error ? describeError(error) : "SSH assistant worker exited mid-request");
				this.session = undefined;
				this.approvals.reset();
				if (!this.lifetime.signal.aborted) this.set({ running: false, streamingMessage: undefined, tools: [], error: error?.message }, true);
			},
		});
		live = opened.session;
		try {
			this.lifetime.signal.throwIfAborted();
			const { state } = opened;
			writeFileAtomic(this.identityFile(), JSON.stringify({ id, file: state.file, model }));
			this.session = live;
			this.set({ models, model: selected, phase: "ready", sessionId: id, sessionFile: state.file, error: undefined, tools: [] });
			this.sync(state);
		} catch (error) { await live.close(); throw error; }
	}

	async reloadModels() {
		if (this.closing) return;
		if (this.busy || this.creating || this.state.dialogs.length) { this.catalogDirty = true; return; }
		try { await this.replace(false); }
		catch (error) { if (!this.closing) this.set({ phase: "ready", model: undefined, models: [], error: "无法刷新 SSH 助手模型：" + describeError(error) }, true); }
	}

	private async replace(fresh: boolean, selection?: Selection) {
		if (this.busy && this.state.phase !== "starting") throw Error("请先停止当前任务");
		if (this.creating || this.closing) throw Error("节点助手尚未就绪");
		this.changing = true;
		this.catalogDirty = false;
		const previous = this.session;
		this.session = undefined;
		this.approvals.reset();
		this.set({ phase: "starting", error: undefined, ...(fresh && { terminalCommands: [] }) }, true);
		this.creating = (async () => {
			await previous?.close();
			this.lifetime.signal.throwIfAborted();
			await this.create(fresh, selection);
		})();
		try { await this.creating; }
		catch (error) {
			if (!this.closing) this.set({ phase: "ready", running: false, error: (error as Error).message }, true);
			throw error;
		} finally { this.changing = false; this.creating = undefined; }
	}

	async start() {
		if (this.session || this.closing) return;
		return this.creating ?? this.replace(false);
	}

	close(): Promise<void> {
		if (this.closing) return this.closing;
		this.lifetime.abort(); this.approvals.reset();
		this.set({ phase: "closed", running: false, dialogs: [], streamingMessage: undefined }, true);
		this.closing = (async () => {
			await this.creating?.catch(() => {});
			try { await this.session?.close(); }
			finally { this.session = undefined; clearTimeout(this.timer); }
		})();
		return this.closing;
	}

	async prompt(text: string, mode?: "steer" | "followUp") {
		if (typeof text !== "string" || !text.trim() || text.length > 200000) throw Error("消息无效");
		if (!this.session) await this.start();
		const session = this.session;
		if (!session || !this.state.model) throw Error("请先配置 SSH 助手的 Pi 模型");
		if (this.state.phase !== "ready" || this.changing || this.state.running && !mode) throw Error("节点 Agent 正在处理请求");
		this.set({ running: true, error: undefined }, true);
		try {
			await session.request({ kind: "prompt", text: assistantPrompt(text), mode });
		} catch (error) {
			await this.refresh().catch(() => {});
			throw error;
		}
	}
	async abort() { this.approvals.reset(); await this.session?.request({ kind: "abort" }); }
	async newSession() { await this.replace(true); }
	async model(provider: string, modelId: string) {
		if (!this.state.models.some(m => m.id === modelId && m.provider === provider)) throw Error("节点模型不可用");
		await this.replace(false, { provider, modelId });
	}
	dialog(id: string, response: { cancelled?: boolean; confirmed?: boolean; remember?: boolean; value?: string }) {
		this.approvals.respond(id, response.confirmed === true && !response.cancelled, response.remember);
	}
}
