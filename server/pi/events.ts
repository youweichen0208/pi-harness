import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { SlashCommandInfo, UiMessage } from "../protocol.js";
import { describeError, type PiEvent, type WorkerState } from "./ipc.js";
import type { guardedSession } from "./session-file.js";
import { displayArguments, isRecord, projectMessageWithMap, projectModel, transcript } from "./presentation.js";

function commands(session: AgentSession): SlashCommandInfo[] {
	const extensions = session.extensionRunner.getRegisteredCommands().map(command => ({
		name: command.invocationName, description: command.description, source: "extension" as const,
	}));
	const skills = session.resourceLoader.getSkills().skills.map(skill => ({
		name: "skill:" + skill.name, description: skill.description, source: "skill" as const,
	}));
	const prompts = session.promptTemplates.map(template => ({
		name: template.name, description: template.description, source: "prompt" as const,
	}));
	return [...extensions, ...skills, ...prompts];
}

export class SessionEvents {
	private active = new Map<string, { toolCallId: string; toolName: string; startedAt: number; parentToolCallId?: string }>();
	private durations = new Map<string, number>();
	private messageIndex = 0;
	private settled = true;
	private live: UiMessage | null = null;
	private unsubscribe: () => void;
	private pending?: NodeJS.Immediate;
	private changed = false;
	private admissions = 0;
	private warmingCost?: number;
	private completedThinking = new Map<number, Record<number, number>>();
	private thinkingStarted = new Map<number, number>();
	private thinkingDurations: Record<number, number> = {};

	constructor(readonly session: AgentSession, readonly file: ReturnType<typeof guardedSession>, readonly send: (event: PiEvent) => void, private plan: import("./extensions/plan.js").PlanExtension,
		private children: import("./extensions/subagents.js").Subagents, private tasks: import("./extensions/tasks.js").Tasks,
		private monitor?: import("./request-collector.js").RequestCollector,
		private restrictedHooks?: import("./assistant-runtime.js").RestrictedMonitorHooks) {
		this.unsubscribe = session.subscribe(event => this.receive(event));
	}

	get idle() {
		return this.settled && !this.admissions && this.session.isIdle && !this.session.isBashRunning &&
			!this.session.isCompacting && !this.session.isRetrying;
	}

	dispose() {
		clearImmediate(this.pending);
		this.unsubscribe();
	}

	async admitting<T>(run: () => Promise<T>): Promise<T> {
		this.admissions++;
		try { return await run(); }
		finally {
			this.admissions--;
			this.publish(true);
		}
	}

	snapshot(full = false, catalog = false): WorkerState {
		const s = this.session;
		const stats = s.getSessionStats();
		const contextUsage = s.getContextUsage();
		const mode = s.settingsManager.getCacheWarmingMode();
		const warming = s.cacheWarmingStatus;
		if (warming && (full || this.warmingCost === undefined)) {
			// Match Pi's getSessionStats scope, including costs before compaction.
			// The native total already includes these usage entries.
			this.warmingCost = s.sessionManager.getEntries().reduce((sum, entry) =>
				entry.type === "usage" && entry.kind === "cache_warm" ? sum + entry.usage.cost.total : sum, 0);
		}
		let messages;
		if (full) {
			messages = transcript(s.sessionManager, this.completedThinking);
			for (const message of messages) {
				if (message.role === "toolResult" && message.toolCallId && this.durations.has(message.toolCallId)) {
					message.durationMs = this.durations.get(message.toolCallId);
				}
			}
			this.messageIndex = messages.length;
		}
		return {
			tasks: this.tasks?.view() ?? { todos: [], jobs: [] }, children: this.children?.view() ?? { agents: [], agentEvents: [] },
			plan: this.plan?.view(), sessionId: s.sessionId, file: s.sessionFile!, stamp: this.file.stamp, conflict: this.file.detached,
			idle: this.idle, isStreaming: !this.idle, bashRunning: s.isBashRunning, isCompacting: s.isCompacting,
			isRetrying: s.isRetrying, streamingMessage: this.live, name: s.sessionName, messages,
			activeTools: [...this.active.values()].map(({ toolCallId, toolName, startedAt }) => ({ toolCallId, toolName, startedAt })), model: projectModel(s.model) ?? null,
			tools: s.getActiveToolNames(), thinkingLevel: s.thinkingLevel, availableThinkingLevels: s.getAvailableThinkingLevels(),
			runSettings: { autoCompaction: s.autoCompactionEnabled, autoRetry: s.autoRetryEnabled,
				steeringMode: s.steeringMode, followUpMode: s.followUpMode, cacheWarming: mode },
			queue: { steering: [...s.getSteeringMessages()], followUp: [...s.getFollowUpMessages()] },
			stats: { totalMessages: stats.totalMessages, tokens: stats.tokens, cost: stats.cost,
				cacheWarming: warming && (stats.totalMessages || this.warmingCost || warming.state !== "inactive")
					? { mode, state: warming.state, nextWarmAt: warming.nextWarmAt, cost: this.warmingCost ?? 0 }
					: undefined,
				contextUsage: contextUsage ?? { contextWindow: s.model?.contextWindow ?? 0, tokens: null, percent: null } },
			...(catalog && { commands: commands(s) }),
		};
	}

	publish(full = false) {
		this.changed ||= full;
		if (this.pending) return;
		// The SDK publishes message_end before appending it to the manager.
		// Coalesce the state read after this stack has committed the entry.
		this.pending = setImmediate(() => {
			this.pending = undefined;
			this.flush();
		});
	}

	// Publish refreshes in the same ordered IPC stream as deltas and
	// agent_settled. A host awaiting a request result may resume only
	// after Node has already dispatched the rest of the batch.
	checkpoint(full = false) {
		this.send({ type: "state", state: this.snapshot(full, full) });
	}

	private flush() {
		this.send({ type: "state", state: this.snapshot(this.changed) });
		this.changed = false;
	}

	private receive(event: AgentSessionEvent) {
		switch (event.type) {
			case "agent_start":
				this.settled = false;
				break;
			case "agent_end":
				this.restrictedHooks?.sweep("Assistant run ended before provider response completed");
				break;
			case "agent_settled":
				this.settled = true;
				this.restrictedHooks?.sweep("Assistant session settled before provider response completed");
				this.send({ type: "agent_settled" });
				this.active.clear();
				this.live = null;
				this.publish(true);
				return;
			case "message_start":
				if (event.message.role === "assistant") {
					this.thinkingStarted.clear();
					this.thinkingDurations = {};
					this.changed = true;
					this.messageIndex = transcript(this.session.sessionManager).length;
					this.live = projectMessageWithMap(event.message, this.messageIndex)?.message ?? null;
					this.flush();
				}
				return;
			case "message_update": {
				const delta = event.assistantMessageEvent;
				if (delta.type === "thinking_start") this.thinkingStarted.set(delta.contentIndex, Date.now());
				if (delta.type === "thinking_end") {
					const start = this.thinkingStarted.get(delta.contentIndex);
					if (start) this.thinkingDurations[delta.contentIndex] = Date.now() - start;
				}
				const projection = projectMessageWithMap(event.message, this.messageIndex, undefined, this.thinkingDurations);
				if (!projection) return;
				const last = this.live;
				this.live = projection.message;
				if ((delta.type === "text_delta" || delta.type === "thinking_delta") && last?.id === this.live.id) {
					const contentIndex = projection.indexMap.get(delta.contentIndex);
					// The SDK can deliver several events with the same advancing partial.
					// Forward only a verified append to the visible block. A newer,
					// redacted or bounded projection must replace the partial instead.
					if (contentIndex !== undefined && last.content.length === this.live.content.length) {
						const before = last.content[contentIndex], after = this.live.content[contentIndex];
						const append = delta.type === "text_delta"
							? before?.type === "text" && after?.type === "text" && !after.truncated && after.text === before.text + delta.delta
							: before?.type === "thinking" && after?.type === "thinking" && !after.redacted && !after.truncated &&
								after.thinking === before.thinking + delta.delta;
						if (append) {
							this.send({ type: "delta", messageId: this.live.id, delta: { type: delta.type, contentIndex, delta: delta.delta } });
							return;
						}
					}
				}
				if (delta.type === "toolcall_delta") this.publish();
				else this.flush();
				return;
			}
			case "message_end":
				if (event.message.role === "assistant") {
					this.restrictedHooks?.onMessageEnd(event.message);
					for (const [index, started] of this.thinkingStarted) {
						this.thinkingDurations[index] ??= Date.now() - started;
					}
					this.completedThinking.set(event.message.timestamp, this.thinkingDurations);
					this.live = null;
				}
				this.publish(true);
				return;
			case "turn_end":
				this.restrictedHooks?.onTurnEnd(event.toolResults.length > 0);
				break;
			case "tool_execution_start": {
				this.restrictedHooks?.onToolStart(event.toolCallId);
				const tool = {
					toolCallId: event.toolCallId, toolName: event.toolName, startedAt: Date.now(),
					...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {}),
				};
				this.active.set(tool.toolCallId, tool);
				this.send({ type: "tool_status", ...tool, running: true, isError: false, argumentsText: displayArguments(event.args).slice(0, 64000) });
				break;
			}
			case "tool_execution_update": {
				const partial = event.partialResult;
				if (!isRecord(partial) || !Array.isArray(partial.content)) return;
				const output = partial.content.flatMap(item => isRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : []);
				if (output.length) this.send({ type: "tool_delta", toolCallId: event.toolCallId, toolName: event.toolName,
					delta: output.join("\n").slice(-64000), replace: true });
				return;
			}
			case "tool_execution_end": {
				this.restrictedHooks?.onToolEnd(event.toolCallId, event.isError, event.result);
				const start = this.active.get(event.toolCallId);
				const completedAt = Date.now();
				const durationMs = start && Math.max(0, completedAt - start.startedAt);
				if (durationMs !== undefined) this.durations.set(event.toolCallId, durationMs);
				const details = isRecord(event.result) && isRecord(event.result.details) ? event.result.details : undefined;
				const parentToolCallId = event.parentToolCallId ?? start?.parentToolCallId;
				this.send({ type: "tool_status", toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError,
					...(parentToolCallId ? { parentToolCallId } : {}),
					running: false, startedAt: start?.startedAt, completedAt, durationMs,
					exitCode: typeof details?.exitCode === "number" ? details.exitCode : undefined });
				this.active.delete(event.toolCallId);
				break;
			}
			case "bash_execution_update":
				if (event.id) this.send({ type: "tool_delta", toolCallId: event.id, toolName: "user_bash", delta: event.delta, replace: false });
				return;
			case "entry_appended":
				if (event.entry.type !== "usage" || event.entry.kind !== "cache_warm") return;
				this.warmingCost = undefined;
				break;
			case "queue_update":
				break;
			case "auto_retry_start":
				if (this.restrictedHooks) this.restrictedHooks.onAutoRetry();
				else this.monitor?.noteAutoRetry("parent");
				this.send({
					type: "auto_retry_start",
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					delayMs: event.delayMs,
					errorMessage: describeError(event.errorMessage),
				});
				break;
			case "auto_retry_end":
				this.send({
					type: "auto_retry_end",
					success: event.success,
					attempt: event.attempt,
					...(event.finalError ? { finalError: describeError(event.finalError) } : {}),
				});
				break;
			case "compaction_start":
				this.send({ type: "compaction_start", reason: event.reason });
				break;
			case "compaction_end":
				this.send({
					type: "compaction_end",
					reason: event.reason,
					aborted: event.aborted,
					willRetry: event.willRetry,
					...(event.errorMessage ? { errorMessage: describeError(event.errorMessage) } : {}),
				});
				break;
			case "summarization_retry_scheduled":
				this.send({
					type: "summarization_retry_scheduled",
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					delayMs: event.delayMs,
					errorMessage: describeError(event.errorMessage),
				});
				break;
			case "summarization_retry_attempt_start":
				this.send({
					type: "summarization_retry_attempt_start",
					source: event.source,
					...("reason" in event && event.reason ? { reason: event.reason } : {}),
				});
				break;
			case "summarization_retry_finished":
				this.send({ type: "summarization_retry_finished" });
				break;
			default: return;
		}
		this.publish();
	}
}
