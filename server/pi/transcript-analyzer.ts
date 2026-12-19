import { existsSync } from "node:fs";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type {
	RequestActor,
	RequestMonitorSnapshot,
	RequestRecord,
	RequestSdkDiagnostic,
	RequestToolCallSummary,
} from "../protocol.js";
import { childHistory, savedAgents } from "./extensions/agent-history.js";
import { isPlanning, planEntry, type PlanRecord } from "./extensions/plan-state.js";
import { describeError } from "./ipc.js";
import { analyzeRequestRecords, type MonitorPolicyContext } from "./request-monitor-rules.js";
import { readSession } from "./session-file.js";

function parseTimestamp(value: unknown, fallback = 0): number {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const ms = Date.parse(value);
		if (Number.isFinite(ms)) return ms;
	}
	return fallback;
}

function rawUsageOf(usage: unknown): { input: number; output: number; cacheRead: number; cacheWrite: number } {
	if (!usage || typeof usage !== "object") return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const u = usage as Record<string, unknown>;
	return {
		input: typeof u.input === "number" && Number.isFinite(u.input) ? Math.max(0, u.input) : 0,
		output: typeof u.output === "number" && Number.isFinite(u.output) ? Math.max(0, u.output) : 0,
		cacheRead: typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) ? Math.max(0, u.cacheRead) : 0,
		cacheWrite: typeof u.cacheWrite === "number" && Number.isFinite(u.cacheWrite) ? Math.max(0, u.cacheWrite) : 0,
	};
}

function costOf(usage: unknown): number {
	if (!usage || typeof usage !== "object") return 0;
	const cost = (usage as { cost?: { total?: unknown } }).cost?.total;
	return typeof cost === "number" && Number.isFinite(cost) ? Math.max(0, cost) : 0;
}

function extractDiagnostics(message: Record<string, unknown>): RequestSdkDiagnostic[] | undefined {
	const raw = message.diagnostics;
	if (!Array.isArray(raw) || !raw.length) return undefined;
	const out: RequestSdkDiagnostic[] = [];
	for (const item of raw.slice(0, 8)) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const type = typeof rec.type === "string" ? rec.type : "diagnostic";
		const errMsg = rec.error && typeof rec.error === "object" && typeof (rec.error as Record<string, unknown>).message === "string"
			? (rec.error as Record<string, unknown>).message as string
			: typeof rec.message === "string" ? rec.message : JSON.stringify(rec.details ?? {}).slice(0, 200);
		out.push({ type: type.slice(0, 80), message: describeError(errMsg).slice(0, 400) });
	}
	return out.length ? out : undefined;
}

function toolResultPreview(content: unknown): string | undefined {
	if (typeof content === "string") return describeError(content).slice(0, 200);
	if (Array.isArray(content)) {
		const text = content
			.filter(p => p && typeof p === "object" && (p as { type?: unknown }).type === "text" && typeof (p as { text?: unknown }).text === "string")
			.map(p => (p as { text: string }).text)
			.join(" ");
		if (text.trim()) return describeError(text.trim()).slice(0, 200);
	}
	return undefined;
}

/**
 * Extract ordered transcript records from Pi session entries (either main session or a
 * single subagent transcript) without mutating disk files or spawning any Worker.
 */
export function extractRecordsFromEntries(
	entries: readonly SessionEntry[],
	options: {
		actorKind: "parent" | "subagent";
		actorKey: string;
		agentId?: string;
		agentName?: string;
		parentToolCallId?: string;
		includeSubagentRollupUsage?: boolean;
		ttlResolver?: (provider?: string, model?: string) => number | undefined;
	},
): RequestRecord[] {
	// Pre-index toolResult entries by toolCallId so each assistant turn gets error status.
	const toolResults = new Map<string, { isError: boolean; errorPreview?: string; timestamp?: number }>();
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
		const msg = entry.message as unknown as Record<string, unknown>;
		const id = typeof msg.toolCallId === "string" ? msg.toolCallId : undefined;
		if (!id) continue;
		toolResults.set(id, {
			isError: !!msg.isError,
			errorPreview: msg.isError ? toolResultPreview(msg.content) : undefined,
			timestamp: parseTimestamp(msg.timestamp ?? entry.timestamp),
		});
	}

	const records: RequestRecord[] = [];
	let currentProvider: string | undefined;
	let currentModel: string | undefined;
	let currentThinking: string | undefined;
	let inPlanMode = false;
	let pendingPrefixReset = false;
	let msgCounter = 0;

	for (const entry of entries) {
		const ts = parseTimestamp(entry.timestamp);
		if (entry.type === "model_change") {
			const e = entry as unknown as { provider?: string; modelId?: string };
			if (typeof e.provider === "string") currentProvider = e.provider;
			if (typeof e.modelId === "string") currentModel = e.modelId;
			continue;
		}
		if (entry.type === "thinking_level_change") {
			const e = entry as unknown as { thinkingLevel?: string };
			if (typeof e.thinkingLevel === "string") currentThinking = e.thinkingLevel;
			continue;
		}
		if (entry.type === "custom" && entry.customType === planEntry) {
			const data = entry.data as PlanRecord | undefined;
			if (data && typeof data.mode === "string") inPlanMode = isPlanning(data);
			continue;
		}
		if (entry.type === "compaction") {
			pendingPrefixReset = true;
			const comp = entry as unknown as { usage?: unknown; firstKeptEntryId?: string | null };
			if (comp.usage) {
				const raw = rawUsageOf(comp.usage);
				const promptTokens = raw.input + raw.cacheRead + raw.cacheWrite;
				records.push({
					seq: 0,
					source: "transcript",
					actor: "compaction",
					actorKey: "compaction",
					startedAt: ts,
					provider: currentProvider,
					model: currentModel,
					rawUsage: raw,
					usage: { ...raw, promptTokens, totalTokens: promptTokens + raw.output },
					cost: costOf(comp.usage),
					attempts: [{ attempt: 1, startedAt: ts, outcome: "ok" }],
					note: "Context compaction summarization",
				});
			}
			continue;
		}
		if (entry.type === "branch_summary") {
			pendingPrefixReset = true;
			const bs = entry as unknown as { usage?: unknown };
			if (bs.usage) {
				const raw = rawUsageOf(bs.usage);
				const promptTokens = raw.input + raw.cacheRead + raw.cacheWrite;
				records.push({
					seq: 0,
					source: "transcript",
					actor: "branch-summary",
					actorKey: "branch-summary",
					startedAt: ts,
					provider: currentProvider,
					model: currentModel,
					rawUsage: raw,
					usage: { ...raw, promptTokens, totalTokens: promptTokens + raw.output },
					cost: costOf(bs.usage),
					attempts: [{ attempt: 1, startedAt: ts, outcome: "ok" }],
					note: "Branch navigation summary",
				});
			}
			continue;
		}
		if (entry.type === "usage") {
			const uEntry = entry as unknown as { kind?: string; provider?: string; model?: string; usage?: unknown; note?: string };
			if (uEntry.kind === "subagent" && !options.includeSubagentRollupUsage) continue;
			const raw = rawUsageOf(uEntry.usage);
			const promptTokens = raw.input + raw.cacheRead + raw.cacheWrite;
			const actor: RequestActor = uEntry.kind === "cache_warm" ? "cache-warm" : "unattributed";
			records.push({
				seq: 0,
				source: "transcript",
				actor,
				actorKey: actor === "cache-warm" ? options.actorKey : "unattributed",
				startedAt: ts,
				provider: typeof uEntry.provider === "string" ? uEntry.provider : currentProvider,
				model: typeof uEntry.model === "string" ? uEntry.model : currentModel,
				rawUsage: raw,
				usage: { ...raw, promptTokens, totalTokens: promptTokens + raw.output },
				cost: costOf(uEntry.usage),
				attempts: [{ attempt: 1, startedAt: ts, outcome: "ok" }],
				note: typeof uEntry.note === "string" ? describeError(uEntry.note).slice(0, 200) : uEntry.kind,
			});
			continue;
		}
		if (entry.type !== "message") continue;
		const msg = entry.message as unknown as Record<string, unknown>;
		if (msg.role === "user" || msg.role === "toolResult") {
			msgCounter++;
			// Credit toolResult-attached usage only if present (rare non-subagent tools)
			if (msg.role === "toolResult" && msg.usage) {
				const raw = rawUsageOf(msg.usage);
				const promptTokens = raw.input + raw.cacheRead + raw.cacheWrite;
				if (promptTokens > 0 || raw.output > 0) {
					records.push({
						seq: 0,
						source: "transcript",
						actor: "unattributed",
						actorKey: "unattributed",
						startedAt: parseTimestamp(msg.timestamp, ts),
						rawUsage: raw,
						usage: { ...raw, promptTokens, totalTokens: promptTokens + raw.output },
						cost: costOf(msg.usage),
						attempts: [{ attempt: 1, startedAt: ts, outcome: "ok" }],
						note: typeof msg.toolName === "string" ? `tool:${msg.toolName}` : "toolResult",
					});
				}
			}
			continue;
		}
		if (msg.role !== "assistant") continue;

		const raw = rawUsageOf(msg.usage);
		const promptTokens = raw.input + raw.cacheRead + raw.cacheWrite;
		const msgTs = parseTimestamp(msg.timestamp, ts);
		const provider = typeof msg.provider === "string" ? msg.provider : currentProvider;
		const model = typeof msg.model === "string" ? msg.model : currentModel;
		const responseModel = typeof msg.responseModel === "string" && msg.responseModel !== model ? msg.responseModel : undefined;
		const api = typeof msg.api === "string" ? msg.api : undefined;
		const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
		const errorMessage = typeof msg.errorMessage === "string" ? describeError(msg.errorMessage).slice(0, 400) : undefined;
		const thinkingLevel = typeof msg.providerThinkingLevel === "string" ? msg.providerThinkingLevel : currentThinking;

		const toolCalls: RequestToolCallSummary[] = [];
		if (Array.isArray(msg.content)) {
			for (const block of msg.content) {
				if (!block || typeof block !== "object") continue;
				const b = block as Record<string, unknown>;
				if (b.type === "toolCall" && typeof b.id === "string" && typeof b.name === "string") {
					const res = toolResults.get(b.id);
					toolCalls.push({
						id: b.id,
						name: b.name,
						...(res ? { isError: res.isError, ...(res.errorPreview ? { errorPreview: res.errorPreview } : {}) } : {}),
					});
				}
			}
		}

		const actor: RequestActor = options.actorKind === "subagent"
			? "subagent"
			: inPlanMode ? "parent-plan" : "parent-normal";
		const outcome = stopReason === "error" ? "stream_error" : stopReason === "aborted" ? "aborted" : "ok";

		records.push({
			seq: 0,
			source: "transcript",
			actor,
			actorKey: options.actorKey,
			...(options.agentId ? { agentId: options.agentId } : {}),
			...(options.agentName ? { agentName: options.agentName } : {}),
			...(options.parentToolCallId ? { parentToolCallId: options.parentToolCallId } : {}),
			startedAt: msgTs,
			endedAt: msgTs,
			provider,
			api,
			model,
			...(responseModel ? { responseModel } : {}),
			thinkingLevel,
			ttlMs: options.ttlResolver?.(provider, model),
			logicalMessageCount: Math.max(1, msgCounter),
			prefixReset: pendingPrefixReset || undefined,
			usageSource: api === "anthropic-messages" ? "anthropic" : api?.startsWith("openai") ? "openai" : "unknown",
			rawUsage: raw,
			usage: { ...raw, promptTokens, totalTokens: promptTokens + raw.output },
			cost: costOf(msg.usage),
			stopReason,
			errorMessage,
			attempts: [{
				attempt: 1,
				startedAt: msgTs,
				outcome,
				...(errorMessage ? { errorMessage } : {}),
			}],
			...(toolCalls.length ? { toolCalls } : {}),
			diagnostics: extractDiagnostics(msg),
		});
		pendingPrefixReset = false;
		msgCounter++;
	}

	return records;
}

export interface AnalyzeTranscriptOptions {
	conversationId: string;
	sessionId: string;
	sessionFile?: string;
	sessionDir?: string;
	cwd: string;
	dataDir: string;
	sinceSeq?: number;
	policy?: MonitorPolicyContext;
	ttlResolver?: (provider?: string, model?: string) => number | undefined;
}

/**
 * Pure read-only transcript analyzer for any active or historical conversation.
 * Uses `readSession` (`parseSessionEntries`), never spawns a Worker and never mutates disk.
 */
export function analyzeConversationTranscript(opts: AnalyzeTranscriptOptions): RequestMonitorSnapshot {
	const allRecords: RequestRecord[] = [];
	if (opts.sessionFile && existsSync(opts.sessionFile)) {
		const session = readSession(opts.sessionFile, opts.cwd, opts.sessionId, opts.sessionDir);
		const entries = session.getEntries();
		const branch = session.getBranch();
		const agents = savedAgents(branch);

		// Load child transcripts where present; fall back to parent `kind:"subagent"` rollup only if missing.
		const subagentRecords: RequestRecord[] = [];
		let loadedAnySubagentFile = false;
		for (const agent of agents) {
			try {
				const child = childHistory(opts.dataDir, opts.sessionId, agent.id, opts.cwd);
				const childRecs = extractRecordsFromEntries(child.getEntries(), {
					actorKind: "subagent",
					actorKey: `subagent:${agent.id}`,
					agentId: agent.id,
					agentName: agent.title || agent.name,
					parentToolCallId: agent.parentToolCallId,
					includeSubagentRollupUsage: false,
					ttlResolver: opts.ttlResolver,
				});
				if (childRecs.length) {
					loadedAnySubagentFile = true;
					subagentRecords.push(...childRecs);
				}
			} catch {
				/* Child file missing or unreadable; rollup usage fallback handles accounting below. */
			}
		}

		const parentRecs = extractRecordsFromEntries(entries, {
			actorKind: "parent",
			actorKey: "parent",
			includeSubagentRollupUsage: !loadedAnySubagentFile,
			ttlResolver: opts.ttlResolver,
		});
		allRecords.push(...parentRecs, ...subagentRecords);
	}

	allRecords.sort((a, b) => a.startedAt - b.startedAt);
	const sequenced = allRecords.map((rec, i) => ({ ...rec, seq: i + 1 }));
	const { records, summary, alerts } = analyzeRequestRecords(sequenced, opts.policy);
	const nextSeq = records.length;
	const since = typeof opts.sinceSeq === "number" && Number.isSafeInteger(opts.sinceSeq) && opts.sinceSeq >= 0
		? opts.sinceSeq
		: undefined;
	const reset = since !== undefined && since > nextSeq;
	const sliced = since !== undefined && !reset ? records.filter(r => r.seq > since) : records;

	return {
		conversationId: opts.conversationId,
		sessionId: opts.sessionId,
		nextSeq,
		...(reset ? { reset: true } : {}),
		captureMode: "transcript-only",
		reconciledWithSessionStats: true,
		summary,
		alerts,
		records: sliced,
	};
}

/** Build a sanitized, self-contained JSON diagnostic bundle (never includes raw prompt previews or secrets). */
export function buildSanitizedExport(snapshot: RequestMonitorSnapshot) {
	return {
		schemaVersion: 1,
		exportedAt: new Date().toISOString(),
		conversationId: snapshot.conversationId,
		sessionId: snapshot.sessionId,
		captureMode: snapshot.captureMode,
		reconciledWithSessionStats: snapshot.reconciledWithSessionStats,
		summary: snapshot.summary,
		alerts: snapshot.alerts,
		records: snapshot.records.map(({ systemPreview: _sp, ...rest }) => rest),
		...(snapshot.planChain ? { planChain: snapshot.planChain } : {}),
	};
}
