import { randomUUID } from "node:crypto";
import { Type, type Static } from "typebox";
import {
	createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices, createEditToolDefinition, createWriteToolDefinition, defineTool,
	type AgentSession, type AgentSessionEvent, type AgentSessionRuntime, type ExtensionAPI, type ExtensionContext, type ExtensionFactory, type ModelRuntime,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { PiActivity, PiAgent } from "../../protocol.js";
import { agentEntry, childSession, savedAgents, worktreeArea } from "./agent-history.js";
import { isThinking, modelSpec, resolveModel, thinkingLevels, type Thinking } from "./agent-models.js";
import { describeRoles, loadRoles, narrowTools, type AgentRole } from "./agent-roles.js";
import { confine, create, discard, finish, inspect, sweep, type Outcome, type Tree } from "./agent-worktree.js";
import { collectRuntimeDiagnostics, formatExtensionError } from "../diagnostics.js";
import { describeError } from "../ipc.js";
import type { SubagentActorMeta } from "../request-collector.js";

export const readOnlyChildTools: string[] = ["read", "grep", "find", "ls"];
export const childTools: string[] = [...readOnlyChildTools, "bash", "write", "edit"];
// Children that can change files are the only ones worth isolating.
const writingTools = ["bash", "write", "edit"];
const DEFAULT_SUBAGENT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_SUBAGENT_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_SUBAGENT_MAX_TURNS = 40;
const MAX_SUBAGENT_MAX_TURNS = 100;
const SUMMARY_MAX_CHARS = 2000;
const SUMMARY_TRUNCATED_SUFFIX = "\n… [truncated; inspect subagent transcript]";
const capSummary = (text: string) => text.length > SUMMARY_MAX_CHARS
	? text.slice(0, SUMMARY_MAX_CHARS - SUMMARY_TRUNCATED_SUFFIX.length) + SUMMARY_TRUNCATED_SUFFIX
	: text;
const assistantText = (msg: { role: string; content?: unknown }) => msg.role === "assistant" && Array.isArray(msg.content)
	? msg.content.flatMap(part => part && typeof part === "object" && "type" in part && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n").trim()
	: "";
const lastAssistantText = (messages: readonly { role: string; content?: unknown }[]) => messages.map(assistantText).findLast(Boolean) ?? "";
const tools = Type.Optional(Type.Array(Type.String({ enum: childTools }), { maxItems: childTools.length }));
const timeoutMs = Type.Optional(Type.Integer({ minimum: 1000, maximum: MAX_SUBAGENT_TIMEOUT_MS }));
const maxTurns = Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_SUBAGENT_MAX_TURNS }));
const modelField = Type.Optional(Type.String({ minLength: 1, maxLength: 200 }));
const thinkingField = Type.Optional(Type.String({ enum: thinkingLevels }));
const isolationField = Type.Optional(Type.String({ enum: ["worktree"] }));
const assignment = Type.Object({
	name: Type.String({ minLength: 1, maxLength: 100 }),
	task: Type.String({ minLength: 1, maxLength: 32000 }),
	agent: Type.Optional(Type.String({ maxLength: 100 })), solutionSpace: Type.Optional(Type.String({ maxLength: 4000 })),
	tools, timeoutMs, maxTurns, model: modelField, thinking: thinkingField, isolation: isolationField,
});
const parameters = Type.Object({
	context: Type.Optional(Type.String({ maxLength: 16000 })), tools, timeoutMs, maxTurns, model: modelField, thinking: thinkingField, isolation: isolationField,
	tasks: Type.Array(assignment, { minItems: 1, maxItems: 4 }),
});
type Params = Static<typeof parameters>;
type Assignment = Static<typeof assignment>;
type AvailableModel = Awaited<ReturnType<ModelRuntime["getAvailable"]>>[number];
/** Everything a child needs, resolved and validated before any child is recorded or started. */
type Plan = {
	id: string; task: Assignment; tools: string[]; timeoutMs?: number; maxTurns?: number; model?: AvailableModel; thinking?: Thinking; role?: AgentRole;
	isolate: boolean; tree?: Tree;
};
type Report = Outcome & { parentDirty?: true };
type Job = { agent: PiAgent; runtime?: AgentSessionRuntime; cancelled: boolean; started: number; done?: Promise<string>; worktree?: Report };
type Events = NonNullable<PiActivity["agentEvents"]>;
type Options = {
	agentDir: string;
	dataDir: string;
	modelRuntime: ModelRuntime;
	changed: () => void;
	canLaunch: () => boolean;
	monitor?: (meta: SubagentActorMeta, isAborted?: () => boolean) => ExtensionFactory;
	onAutoRetry?: (id: string) => void;
};

/** Isolated children write through operations that refuse any path outside their own worktree. */
function confined(tree: Tree, allowed: ReadonlySet<string>) {
	const operations = confine(tree);
	return [
		...(allowed.has("write") ? [createWriteToolDefinition(tree.cwd, { operations: operations.write })] : []),
		...(allowed.has("edit") ? [createEditToolDefinition(tree.cwd, { operations: operations.edit })] : []),
	] as unknown as ToolDefinition[];
}

const isolationNote = ({ repo }: Tree) => `[Isolated worktree] Your working directory is a separate git checkout of the parent repository at commit ${repo.base.slice(0, 12)}. `
	+ `Use paths relative to the working directory: absolute paths under ${repo.root} are the parent's checkout and cannot be changed with write or edit. `
	+ "Uncommitted changes and ignored files (such as node_modules) in the parent are not present here.";

/** What a worktree left behind, for the activity feed. Empty when there is nothing to tell. */
function leftBehind(outcome: Outcome) {
	if (!outcome.changed) return outcome.note ?? "";
	const size = outcome.fileCount === undefined ? "" : ` (${outcome.fileCount} file${outcome.fileCount === 1 ? "" : "s"}, +${outcome.insertions ?? 0} -${outcome.deletions ?? 0})`;
	return `Changes kept on ${outcome.branch ? "branch " + outcome.branch : "a detached HEAD"}${size} in ${outcome.path}${outcome.note ? "; " + outcome.note : ""}`;
}

export class Subagents {
	private api!: ExtensionAPI;
	private jobs = new Map<string, Job>();
	private agents = new Map<string, PiAgent>();
	private events: Events = [];
	private timer?: NodeJS.Timeout;
	private closing = false;
	private listed = "";
	// Worktrees this instance is responsible for; the crash sweep must never treat them as orphans.
	private claims = new Set<string>();
	private sweeping: Promise<void> = Promise.resolve();

	constructor(private options: Options) {}
	get running() { return this.jobs.size; }
	/** Settles once the worktrees a crashed process left behind have been dealt with. */
	get recovery() { return this.sweeping; }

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
			this.options.onAutoRetry?.(id);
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

	private async abortSession(session?: AgentSession) {
		if (!session) return;
		session.abortRetry();
		session.abortCompaction();
		session.abortBash();
		await session.abort();
	}

	private async cancel(job: Job) {
		job.cancelled = true;
		await this.abortSession(job.runtime?.session);
	}

	/** run() absorbs child failures; this covers bookkeeping that threw after the child had finished. */
	private fail(job: Job, reason: unknown) {
		const error = describeError(reason).slice(0, 400);
		this.jobs.delete(job.agent.id);
		job.agent = { ...job.agent, status: "failed", error };
		this.agents.set(job.agent.id, job.agent);
		this.options.changed();
		return error;
	}

	async shutdown() {
		this.closing = true;
		clearTimeout(this.timer);
		this.timer = undefined;
		const active = [...this.jobs.values()];
		await Promise.allSettled(active.map(job => this.cancel(job)));
		await Promise.allSettled(active.map(job => job.done));
		await this.sweeping;
	}

	private async run(job: Job, ctx: ExtensionContext, plan: Plan, context: string, signal?: AbortSignal) {
		const { id } = job.agent;
		const { task } = plan;
		const { agentDir, dataDir, modelRuntime } = this.options;
		const allowed = new Set(plan.tools);
		const chosen = plan.model ?? ctx.model;
		// Only the working directory moves. The child's transcript stays filed under the parent's own workspace.
		const cwd = plan.tree?.cwd ?? ctx.cwd;
		const limitTurns = plan.maxTurns ?? DEFAULT_SUBAGENT_MAX_TURNS;
		const limitMs = plan.timeoutMs ?? DEFAULT_SUBAGENT_TIMEOUT_MS;
		let completedTurns = 0;
		let limitReason: string | undefined;
		const guard: ExtensionFactory = pi => {
			pi.on("before_provider_request", (_event, guardCtx) => {
				if (limitReason) {
					guardCtx.abort();
					return;
				}
				if (completedTurns >= limitTurns) {
					limitReason = `Subagent reached turn limit (${limitTurns})`;
					guardCtx.abort();
				}
			});
			pi.on("tool_call", event => {
				if (limitReason) return { block: true, reason: limitReason };
				if (!allowed.has(event.toolName) || !childTools.includes(event.toolName)) {
					return { block: true, reason: "Tool unavailable to subagents" };
				}
			});
		};
		const abort = () => { void this.cancel(job).catch(() => {}); };
		signal?.addEventListener("abort", abort, { once: true });
		const deadlineTimer = setTimeout(() => {
			if (limitReason || job.cancelled) return;
			limitReason = `Subagent timed out after ${limitMs}ms`;
			void this.abortSession(job.runtime?.session).catch(() => {});
		}, limitMs);
		deadlineTimer.unref();
		let off: (() => void) | undefined;
		let summary = "", status: PiAgent["status"] = "failed", failureDetail: string | undefined;
		try {
			const manager = childSession(dataDir, ctx.sessionManager.getSessionId(), id, ctx.cwd);
			const custom = plan.tree ? confined(plan.tree, allowed) : [];
			const runtime = job.runtime = await createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
				const services = await createAgentSessionServices({
					cwd, agentDir, modelRuntime, resourceLoaderOptions: {
						noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
						disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"],
						extensionFactories: [
							guard,
							...(this.options.monitor ? [{
								name: "harness-subagent-monitor",
								factory: this.options.monitor({
									agentId: id,
									agentName: task.name,
									role: plan.role?.name,
									worktree: !!plan.tree,
									parentToolCallId: job.agent.parentToolCallId,
								}, () => !!limitReason),
								hidden: true,
							}] : []),
						],
						// The override form keeps any discovered APPEND_SYSTEM.md; a plain string would be read as a file path.
						...(plan.role?.prompt && { appendSystemPromptOverride: (base: string[]) => [...base, `# Subagent role: ${plan.role?.name}\n\n${plan.role?.prompt}`] }),
					},
				});
				const result = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent,
					model: chosen, thinkingLevel: plan.thinking ?? ctx.thinkingLevel, tools: [...allowed], ...(custom.length && { customTools: custom }) });
				return { ...result, services, diagnostics: collectRuntimeDiagnostics(services, result.modelFallbackMessage, !!result.session.model) };
			}, { cwd, agentDir, sessionManager: manager });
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
				off = s.subscribe(event => {
					if (event.type === "turn_end") {
						completedTurns++;
						if (!limitReason && completedTurns >= limitTurns && event.toolResults.length > 0) {
							limitReason = `Subagent reached turn limit (${limitTurns})`;
							void this.abortSession(s).catch(() => {});
						}
					}
					this.progress(id, event);
				});
			};
			runtime.setRebindSession(bind);
			await bind(runtime.session);
			if (limitReason) throw Error(limitReason);
			if (job.cancelled || signal?.aborted || this.closing) throw Error("Cancelled");
			const input = [plan.tree && isolationNote(plan.tree), context, task.task, task.solutionSpace].filter(Boolean).join("\n\n");
			await runtime.session.prompt(input, { expandPromptTemplates: false });
			if (limitReason) throw Error(limitReason);
			const last = runtime.session.messages.findLast(m => m.role === "assistant");
			if (last?.role !== "assistant" || last.stopReason === "error") throw Error(last?.errorMessage || "Child session ended without an answer");
			if (last.stopReason === "aborted") job.cancelled = true;
			const extracted = assistantText(last) || lastAssistantText(runtime.session.messages)
				|| "(Completed without final text output; inspect subagent transcript)";
			summary = capSummary(extracted);
			status = "completed";
		} catch (error) {
			failureDetail = describeError(error).slice(0, 400);
			summary = failureDetail;
			// A limit stops a child mid-task; keep what it had already written instead of discarding it.
			const partial = limitReason && job.runtime ? lastAssistantText(job.runtime.session.messages) : "";
			if (partial) summary += `\n\nPartial output before stopping:\n${capSummary(partial)}`;
		}
		finally {
			clearTimeout(deadlineTimer);
			off?.();
			signal?.removeEventListener("abort", abort);
			if (job.runtime && !this.closing) {
				const usage = {
					input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				};
				let provider = chosen?.provider ?? "";
				let model = chosen?.id ?? "";
				for (const entry of job.runtime.session.sessionManager.getEntries()) {
					const u = entry.type === "message" && entry.message.role === "assistant" ? entry.message.usage
						: entry.type === "usage" ? entry.usage : undefined;
					if (!u) continue;
					if (entry.type === "message" && entry.message.role === "assistant") {
						provider = entry.message.provider || provider;
						model = entry.message.model || model;
					}
					usage.input += u.input || 0;
					usage.output += u.output || 0;
					usage.cacheRead += u.cacheRead || 0;
					usage.cacheWrite += u.cacheWrite || 0;
					usage.totalTokens += u.totalTokens || 0;
					usage.cost.input += u.cost?.input || 0;
					usage.cost.output += u.cost?.output || 0;
					usage.cost.cacheRead += u.cost?.cacheRead || 0;
					usage.cost.cacheWrite += u.cost?.cacheWrite || 0;
					usage.cost.total += u.cost?.total || 0;
				}
				if ((usage.totalTokens > 0 || usage.cost.total > 0) && provider && model) {
					try { this.api.appendUsage({ kind: "subagent", provider, model, usage, note: task.name }); }
					catch { /* Parent session may already be closing or detached. */ }
				}
			}
			try { await job.runtime?.dispose(); }
			catch (error) { this.pushEvent(id, "diagnostic", `dispose failed: ${describeError(error).slice(0, 400)}`); }
			finally {
				// The child is gone by now; what it wrote is committed (or its empty worktree removed) before it counts as finished.
				if (plan.tree) job.worktree = await this.settle(job, plan.tree);
				this.jobs.delete(id);
				if (!limitReason && (job.cancelled || signal?.aborted)) { status = "aborted"; summary = ""; failureDetail = undefined; }
				job.agent = { ...job.agent, status, durationMs: Date.now() - job.started, ...(status === "failed" && failureDetail ? { error: failureDetail } : {}) };
				this.record(job.agent);
			}
		}
		return summary;
	}

	/** Synchronous launch gate. Re-run after any await, so concurrent calls cannot jointly exceed the cap. */
	private gate(ctx: ExtensionContext, count: number, signal?: AbortSignal) {
		if (!ctx.model || this.closing || !this.options.canLaunch() || signal?.aborted) throw Error("Subagent launch unavailable");
		if (!count || this.running + count > 4) throw Error("At most four concurrent subagents");
	}

	/** Gives every plan that asks for isolation its own worktree, or fails before any child starts. */
	private async provision(plans: readonly Plan[], ctx: ExtensionContext, signal?: AbortSignal) {
		const wanted = plans.filter(plan => plan.isolate);
		if (!wanted.length) return;
		const repo = await inspect(ctx.cwd, signal);
		const area = worktreeArea(this.options.dataDir, ctx.sessionManager.getSessionId(), true);
		// Claimed before anything is written, so the crash sweep can never mistake a worktree being made for an orphan.
		for (const plan of wanted) this.claims.add(plan.id);
		const made = await Promise.allSettled(wanted.map(plan => create(repo, area, plan.id, plan.task.name, signal)));
		made.forEach((result, index) => { if (result.status === "fulfilled") wanted[index].tree = result.value; });
		const failed = made.find((result): result is PromiseRejectedResult => result.status === "rejected");
		if (!failed) return;
		await this.drop(plans);
		throw failed.reason;
	}

	/** Releases the worktrees of plans that will never run. Never throws. */
	private async drop(plans: readonly Plan[]) {
		await Promise.all(plans.filter(plan => plan.isolate).map(async plan => {
			if (plan.tree) await discard(plan.tree);
			plan.tree = undefined;
			this.claims.delete(plan.id);
		}));
	}

	/** Ends an isolated child's worktree: commits what it wrote, or removes it when it changed nothing. Never throws. */
	private async settle(job: Job, tree: Tree): Promise<Report> {
		job.runtime = undefined;
		const outcome = await finish(tree);
		this.claims.delete(tree.id);
		const left = leftBehind(outcome);
		if (left) this.pushEvent(tree.id, "diagnostic", left.slice(0, 400));
		return outcome.changed && tree.repo.dirty ? { ...outcome, parentDirty: true } : outcome;
	}

	/** Finishes the worktrees a crashed process left in this session, and says where their work went. */
	private async recover(ctx: ExtensionContext) {
		let area: string;
		try { area = worktreeArea(this.options.dataDir, ctx.sessionManager.getSessionId(), false); }
		catch { return; }
		for (const { id, name, outcome } of await sweep(area, this.claims)) {
			const left = leftBehind(outcome);
			if (left) this.pushEvent(id, "diagnostic", `Recovered "${name.slice(0, 60)}": ${left}`.slice(0, 400));
		}
	}

	private catalog(ctx: ExtensionContext) {
		return loadRoles({ agentDir: this.options.agentDir, cwd: ctx.cwd, trusted: ctx.isProjectTrusted(), tools: childTools });
	}

	/** Resolve and validate every assignment up front; nothing is recorded or started if any is invalid. */
	private async prepare(args: Params, ctx: ExtensionContext): Promise<Plan[]> {
		// Roles are re-read on use, so edits apply without a restart; assignments that name no agent never touch the disk.
		const catalog = args.tasks.some(task => task.agent) ? await this.catalog(ctx) : undefined;
		const plans: Plan[] = args.tasks.map(task => {
			// Least privilege by default: children only get read-only tools unless the parent explicitly requests write/edit/bash.
			const granted = task.tools ?? args.tools ?? readOnlyChildTools;
			if (!task.name.trim() || !task.task.trim() || granted.some(tool => !childTools.includes(tool))) throw Error("Invalid child task or tools");
			const broken = task.agent ? catalog?.invalid.get(task.agent) : undefined;
			if (broken) throw Error(`Role "${task.agent}" is invalid: ${broken}`);
			// An agent that names no role stays a display label.
			const role = task.agent ? catalog?.roles.get(task.agent) : undefined;
			const tools = role ? narrowTools(granted, role) : granted;
			if (role && !tools.length) {
				throw Error(`Role "${role.name}" only allows ${role.tools?.join(", ")}, none of which were granted (${granted.join(", ")}). Pass them in tools.`);
			}
			const level = task.thinking ?? args.thinking ?? role?.thinking;
			if (level !== undefined && !isThinking(level)) throw Error("Invalid thinking level");
			// Isolation is for children that can change files; a read-only child has nothing to isolate and needs no repository.
			const isolate = (task.isolation ?? args.isolation) === "worktree" && tools.some(tool => writingTools.includes(tool));
			return { id: randomUUID(), task, tools, role, isolate, timeoutMs: task.timeoutMs ?? args.timeoutMs, maxTurns: task.maxTurns ?? args.maxTurns, thinking: level };
		});
		let available: readonly AvailableModel[] | undefined;
		for (const plan of plans) {
			const explicit = plan.task.model ?? args.model;
			const spec = explicit ?? plan.role?.model;
			if (spec === undefined) continue;
			available ??= await this.options.modelRuntime.getAvailable();
			const found = resolveModel(spec, available, ctx.model);
			if ("error" in found) throw Error(explicit === undefined ? `Role "${plan.role?.name}": ${found.error}` : found.error);
			plan.model = found.model;
		}
		return plans;
	}

	/** Lists the available roles in the `task` description. Roles are optional, so this never throws. */
	private async discover(ctx: ExtensionContext) {
		try {
			const roles = describeRoles(await this.catalog(ctx));
			if (roles === this.listed) return;
			this.listed = roles;
			this.api.registerTool(this.define(roles));
		} catch { /* A broken role directory must not break the session. */ }
	}

	private define(roles: string) {
		return defineTool({
			name: "task", label: "Subagents", parameters,
			description: "Run 1-4 independent subagents in parallel. Prefer direct edits for small or tightly-coupled changes; delegate only for self-contained parallel modules or broad exploration, and keep each child focused. Read-only by default (read, grep, find, ls); pass `tools` for write/edit/bash. Optional `model` (provider/id), `thinking`, `timeoutMs`, `maxTurns`, and `isolation: \"worktree\"` (for writers; starts from committed HEAD without uncommitted/ignored files, auto-removes if clean, else commits to `worktree.branch` at `worktree.path` — merge and remove with git when done)."
				+ (roles && "\n\n" + roles),
			execute: async (parentToolCallId, args, signal, _update, ctx) => {
				this.gate(ctx, args.tasks.length, signal);
				const plans = await this.prepare(args, ctx);
				await this.provision(plans, ctx, signal);
				// Nothing awaits between this check and the registrations below.
				try { this.gate(ctx, plans.length, signal); }
				catch (error) { await this.drop(plans); throw error; }
				const batch: Job[] = [];
				try {
					for (const plan of plans) {
						const { task } = plan;
						const agent: PiAgent = { id: plan.id, title: task.name, name: task.agent || task.name, task: task.task.slice(0, 600), parentToolCallId, status: "running" };
						const job: Job = { agent, started: Date.now(), cancelled: false };
						this.record(agent);
						this.jobs.set(agent.id, job);
						job.done = this.run(job, ctx, plan, args.context ?? "", signal);
						batch.push(job);
					}
				} catch (error) {
					// Registering a later child failed; stop the ones already running instead of orphaning them.
					await Promise.allSettled(batch.map(job => this.cancel(job)));
					await Promise.allSettled(batch.map(job => job.done));
					await this.drop(plans.slice(batch.length));
					throw error;
				}
				const results = await Promise.all(batch.map(async (job, index) => {
					const summary = await job.done?.catch(error => this.fail(job, error));
					const { id, title, status } = job.agent;
					const { model, role } = plans[index];
					return { id, name: title, status, summary, ...(model && { model: modelSpec(model) }), ...(role && { role: role.name }), ...(job.worktree && { worktree: job.worktree }) };
				}));
				return { content: [{ type: "text", text: JSON.stringify(results) }], details: { agents: batch.map(j => j.agent) } };
			},
		});
	}

	readonly factory: ExtensionFactory = pi => {
		this.api = pi;
		this.listed = "";
		pi.on("session_start", async (_, ctx) => {
			this.restore(ctx);
			await this.discover(ctx);
			// In the background: a crashed run's worktrees are committed there, which must not hold up the session.
			this.sweeping = this.sweeping.then(() => this.recover(ctx)).catch(() => {});
		});
		pi.on("session_tree", (_, ctx) => this.restore(ctx));
		pi.on("session_shutdown", () => this.shutdown());
		pi.registerTool(this.define(""));
	};
}
