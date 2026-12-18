import { randomUUID } from "node:crypto";
import { Type, type Static } from "typebox";
import {
	createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices, type AgentSession, type AgentSessionEvent,
	type AgentSessionRuntime, type ExtensionAPI, type ExtensionContext, type ExtensionFactory, type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { PiActivity, PiAgent } from "../../protocol.js";
import { agentEntry, childSession, savedAgents } from "./agent-history.js";
import { collectRuntimeDiagnostics, formatExtensionError } from "../diagnostics.js";
import { describeError } from "../ipc.js";

const childTools = ["read", "grep", "find", "ls", "bash", "write", "edit"];
const tools = Type.Optional(Type.Array(Type.String({ enum: childTools }), { maxItems: childTools.length }));
const assignment = Type.Object({
	name: Type.String({ minLength: 1, maxLength: 100 }),
	task: Type.String({ minLength: 1, maxLength: 32000 }),
	agent: Type.Optional(Type.String({ maxLength: 100 })), solutionSpace: Type.Optional(Type.String({ maxLength: 4000 })), tools,
});
const parameters = Type.Object({
	context: Type.Optional(Type.String({ maxLength: 16000 })), tools,
	tasks: Type.Array(assignment, { minItems: 1, maxItems: 4 }),
});
type Assignment = Static<typeof assignment>;
type Job = { agent: PiAgent; runtime?: AgentSessionRuntime; cancelled: boolean; started: number; done?: Promise<string> };
type Events = NonNullable<PiActivity["agentEvents"]>;
type Options = { agentDir: string; dataDir: string; modelRuntime: ModelRuntime; changed: () => void; canLaunch: () => boolean };

export class Subagents {
	private api!: ExtensionAPI;
	private jobs = new Map<string, Job>();
	private agents = new Map<string, PiAgent>();
	private events: Events = [];
	private timer?: NodeJS.Timeout;
	private closing = false;

	constructor(private options: Options) {}
	get running() { return this.jobs.size; }

	view() {
		return { agents: [...this.agents.values()].reverse(), agentEvents: this.events.slice() };
	}

	private restore(ctx: ExtensionContext) {
		const agents = savedAgents(ctx.sessionManager.getBranch());
		this.agents = new Map(agents.reverse().map(agent => [agent.id, agent]));
		this.events = [];
		this.closing = false;
	}

	private record(agent: PiAgent) {
		this.api.appendEntry(agentEntry, agent);
		this.agents.set(agent.id, agent);
		this.options.changed();
	}

	private pushEvent(id: string, name: string, detail?: string) {
		this.events.push({ id, at: Date.now(), name, ...(detail ? { detail } : {}) });
		if (this.events.length > 120) this.events.shift();
		clearTimeout(this.timer);
		this.timer = undefined;
		this.options.changed();
	}

	private progress(id: string, event: AgentSessionEvent) {
		const name = event.type;
		if (name === "auto_retry_start") {
			const seconds = Math.max(1, Math.round(event.delayMs / 1000));
			this.pushEvent(id, name, `${event.attempt}/${event.maxAttempts} (${seconds}s): ${describeError(event.errorMessage).slice(0, 400)}`);
			return;
		}
		if (name === "auto_retry_end") {
			this.pushEvent(id, name, event.success ? `succeeded (${event.attempt})` : `failed (${event.attempt})${event.finalError ? `: ${describeError(event.finalError).slice(0, 400)}` : ""}`);
			return;
		}
		if (name === "compaction_start") {
			this.pushEvent(id, name, event.reason);
			return;
		}
		if (name === "compaction_end") {
			this.pushEvent(id, name, event.errorMessage ? `failed: ${describeError(event.errorMessage).slice(0, 400)}` : event.aborted ? "aborted" : event.reason);
			return;
		}
		if (name === "summarization_retry_scheduled") {
			const seconds = Math.max(1, Math.round(event.delayMs / 1000));
			this.pushEvent(id, name, `${event.attempt}/${event.maxAttempts} (${seconds}s): ${describeError(event.errorMessage).slice(0, 400)}`);
			return;
		}
		if (name !== "agent_start" && name !== "agent_end" && name !== "turn_start" && name !== "turn_end" &&
			name !== "message_update" && name !== "message_end" && name !== "tool_execution_start" && name !== "tool_execution_end") return;
		let detail: string | undefined;
		if (event.type === "message_update") {
			const delta = event.assistantMessageEvent;
			if (delta.type !== "text_delta") return;
			const last = this.events.findLast(e => e.id === id);
			if (last?.name === name) {
				this.events.splice(this.events.indexOf(last), 1);
				detail = ((last.detail ?? "") + delta.delta).slice(-1024);
			} else detail = delta.delta.slice(-1024);
		} else if (event.type === "message_end" && event.message.role === "assistant" && event.message.stopReason === "error" && event.message.errorMessage) {
			detail = describeError(event.message.errorMessage).slice(0, 400);
		} else if (event.type === "tool_execution_end") {
			detail = event.isError ? `${event.toolName} (error)` : event.toolName;
		} else if ("toolName" in event) detail = event.toolName;
		this.events.push({ id, at: Date.now(), name, detail });
		if (this.events.length > 120) this.events.shift();
		if (name === "message_update") {
			this.timer ??= setTimeout(() => { this.timer = undefined; this.options.changed(); }, 60);
		} else {
			clearTimeout(this.timer);
			this.timer = undefined;
			this.options.changed();
		}
	}

	async control(action: "steer" | "cancel", id?: string, text?: string) {
		const jobs = id ? [this.jobs.get(id)].filter((job): job is Job => !!job) : [...this.jobs.values()];
		if (!jobs.length) throw Error("Subagent is no longer running");
		if (action === "steer") {
			const job = jobs[0];
			if (!id || !job.runtime || job.cancelled || typeof text !== "string" || !text.trim() || text.length > 32000) throw Error("Invalid subagent instruction");
			const session = job.runtime.session;
			if (!session.isStreaming) throw Error("Wait for the child turn to start");
			await session.prompt(text.trim(), { streamingBehavior: "steer", expandPromptTemplates: false });
			return;
		}
		await Promise.all(jobs.map(job => this.cancel(job)));
	}

	private async cancel(job: Job) {
		job.cancelled = true;
		const session = job.runtime?.session;
		if (session) {
			session.abortRetry();
			session.abortCompaction();
			session.abortBash();
			await session.abort();
		}
	}

	async shutdown() {
		this.closing = true;
		clearTimeout(this.timer);
		this.timer = undefined;
		const active = [...this.jobs.values()];
		await Promise.allSettled(active.map(job => this.cancel(job)));
		await Promise.allSettled(active.map(job => job.done));
	}

	private async run(job: Job, ctx: ExtensionContext, task: Assignment, context: string, signal?: AbortSignal) {
		const { id } = job.agent;
		const { agentDir, dataDir, modelRuntime } = this.options;
		const allowed = new Set(task.tools ?? (task.agent === "scout" ? childTools.slice(0, 4) : childTools));
		const guard: ExtensionFactory = pi => {
			pi.on("tool_call", event => {
				if (!allowed.has(event.toolName) || !childTools.includes(event.toolName)) {
					return { block: true, reason: "Tool unavailable to subagents" };
				}
			});
		};
		const abort = () => { void this.cancel(job).catch(() => {}); };
		signal?.addEventListener("abort", abort, { once: true });
		let off: (() => void) | undefined;
		let summary = "", status = "failed", failureDetail: string | undefined;
		try {
			const manager = childSession(dataDir, ctx.sessionManager.getSessionId(), id, ctx.cwd);
			const runtime = job.runtime = await createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
				const services = await createAgentSessionServices({
					cwd: ctx.cwd, agentDir, modelRuntime, resourceLoaderOptions: {
						noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
						disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"], extensionFactories: [guard],
					},
				});
				const result = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent,
					model: ctx.model, thinkingLevel: ctx.thinkingLevel, tools: [...allowed] });
				return { ...result, services, diagnostics: collectRuntimeDiagnostics(services, result.modelFallbackMessage, !!result.session.model) };
			}, { cwd: ctx.cwd, agentDir, sessionManager: manager });
			const bind = async (s: AgentSession) => {
				await s.bindExtensions({
					mode: "rpc",
					onError: failure => this.pushEvent(id, "extension_error", formatExtensionError(failure).slice(0, 400)),
				});
				if (s.getAllTools().some(t => !allowed.has(t.name)) || s.getActiveToolNames().some(t => !allowed.has(t))) {
					throw Error("Unexpected tools in a child session");
				}
				for (const diagnostic of runtime.takeUnreportedDiagnostics()) {
					this.pushEvent(id, "diagnostic", `${diagnostic.type}: ${diagnostic.message.slice(0, 400)}`);
				}
				off = s.subscribe(event => this.progress(id, event));
			};
			runtime.setRebindSession(bind);
			await bind(runtime.session);
			if (job.cancelled || signal?.aborted || this.closing) throw Error("Cancelled");
			const input = [context, task.task, task.solutionSpace].filter(Boolean).join("\n\n");
			await runtime.session.prompt(input, { expandPromptTemplates: false });
			const last = runtime.session.messages.findLast(m => m.role === "assistant");
			if (last?.role !== "assistant" || last.stopReason === "error") throw Error(last?.errorMessage || "Child session ended without an answer");
			if (last.stopReason === "aborted") job.cancelled = true;
			summary = last.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").slice(0, 2000);
			status = "completed";
		} catch (error) {
			failureDetail = describeError(error).slice(0, 400);
			summary = failureDetail;
		}
		finally {
			off?.();
			signal?.removeEventListener("abort", abort);
			try { await job.runtime?.dispose(); }
			finally {
				this.jobs.delete(id);
				if (job.cancelled || signal?.aborted) { status = "aborted"; summary = ""; failureDetail = undefined; }
				job.agent = { ...job.agent, status, durationMs: Date.now() - job.started, ...(status === "failed" && failureDetail ? { error: failureDetail } : {}) };
				this.record(job.agent);
			}
		}
		return summary;
	}

	readonly factory: ExtensionFactory = pi => {
		this.api = pi;
		pi.on("session_start", (_, ctx) => this.restore(ctx));
		pi.on("session_tree", (_, ctx) => this.restore(ctx));
		pi.on("session_shutdown", () => this.shutdown());
		pi.registerTool({
			name: "task", label: "Subagents", parameters,
			description: "Delegate one to four independent tasks with a name and assignment. Supply only their required context. Optionally restrict tools. Returns their summaries.",
			execute: async (parentToolCallId, args, signal, _update, ctx) => {
				if (!ctx.model || this.closing || !this.options.canLaunch() || signal?.aborted) throw Error("Subagent launch unavailable");
				if (!args.tasks.length || this.running + args.tasks.length > 4) throw Error("At most four concurrent subagents");
				const tasks = args.tasks.map(task => ({ ...task, tools: task.tools ?? args.tools }));
				if (tasks.some(task => !task.name.trim() || !task.task.trim() || task.tools?.some(tool => !childTools.includes(tool)))) throw Error("Invalid child task or tools");
				const batch = tasks.map(task => {
					const agent = { id: randomUUID(), title: task.name, name: task.agent || task.name, task: task.task.slice(0, 600), parentToolCallId, status: "running" };
					const job: Job = { agent, started: Date.now(), cancelled: false };
					this.record(agent);
					this.jobs.set(agent.id, job);
					job.done = this.run(job, ctx, task, args.context ?? "", signal);
					return job;
				});
				const results = await Promise.all(batch.map(async job => {
					const summary = await job.done;
					const { id, title, status } = job.agent;
					return { id, name: title, status, summary };
				}));
				return { content: [{ type: "text", text: JSON.stringify(results) }], details: { agents: batch.map(j => j.agent) } };
			},
		});
	};
}
