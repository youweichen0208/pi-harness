import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class TraceRecorder {
	constructor(filePath) {
		this.filePath = filePath;
		this.startedAt = Date.now();
		this.events = [];
		mkdirSync(dirname(filePath), { recursive: true });
		writeFileSync(filePath, "", "utf8");
	}

	record(type, data = {}) {
		const now = Date.now();
		const entry = {
			ts: new Date(now).toISOString(),
			elapsedMs: now - this.startedAt,
			type,
			...data,
		};
		this.events.push(entry);
		appendFileSync(this.filePath, JSON.stringify(entry) + "\n", "utf8");
		return entry;
	}
}

/**
 * Detect proxies (e.g. Anthropic-compatible gateways wrapping Moonshot/Kimi) that return
 * OpenAI-style inclusive `input_tokens` (already containing cache_read + cache_creation).
 * Requires >=2 cached turns with explicit cache writes and consistent small block remainders
 * so standard Anthropic/DeepSeek runs and minimal unit fixtures are never misclassified.
 */
export function detectUsageSemantics(relayRecords = []) {
	const withCache = relayRecords.filter(rec => {
		if (!rec?.usage || rec.usageSource === "openai") return false;
		if (typeof rec.status === "number" && rec.status >= 400) return false;
		return (rec.usage.cacheRead || 0) + (rec.usage.cacheWrite || 0) > 0;
	});
	if (withCache.length < 2) return "standard";
	if (!withCache.some(rec => (rec.usage.cacheWrite || 0) > 0)) return "standard";
	const allInclusive = withCache.every(rec => {
		const cr = rec.usage.cacheRead || 0;
		const cw = rec.usage.cacheWrite || 0;
		const rawIn = rec.usage.input || 0;
		const slack = rawIn - (cr + cw);
		return slack >= 0 && slack <= Math.max(512, (cr + cw) * 0.25);
	});
	return allInclusive ? "inclusive-input" : "standard";
}

export function summarizeRun({
	taskId,
	arm,
	modelLabel,
	wallMs,
	events = [],
	relayRecords = [],
	relayRejected = 0,
	relayExhausted = false,
	verifyResult,
	hygiene,
	planText,
	subagents = [],
	jobs = [],
	error,
}) {
	const toolCounts = {};
	let toolCallsTotal = 0;
	let toolErrorCount = 0;
	let blockedWriteCallsInPlan = 0;
	let planProposed = 0, planAccepted = 0, planDeclined = 0, planAborted = 0;
	let askCount = 0, planSubmitted = 0, freshContextUsed = false;
	let maxConcurrentSubagents = 0;
	let currentSubagents = 0;

	for (const ev of events) {
		if (ev.type === "tool_end") {
			toolCallsTotal++;
			const name = ev.toolName || "unknown";
			toolCounts[name] = (toolCounts[name] || 0) + 1;
			if (ev.isError) {
				toolErrorCount++;
				if (typeof ev.detail === "string" && /blocked in read-only plan mode/i.test(ev.detail)) {
					blockedWriteCallsInPlan++;
				}
			}
		} else if (ev.type === "plan_proposal") {
			planProposed++;
			if (ev.decision === "accept") planAccepted++;
			else if (ev.decision === "decline") planDeclined++;
			else if (ev.decision === "abort") planAborted++;
		} else if (ev.type === "ask_answered") {
			askCount++;
		} else if (ev.type === "plan_submitted") {
			planSubmitted++;
		} else if (ev.type === "plan_approved") {
			if (ev.action === "execute") freshContextUsed = true;
		} else if (ev.type === "subagent_active_count") {
			currentSubagents = ev.count || 0;
			if (currentSubagents > maxConcurrentSubagents) maxConcurrentSubagents = currentSubagents;
		}
	}

	const usageSemantics = detectUsageSemantics(relayRecords);
	let input = 0, rawInput = 0, output = 0, cacheRead = 0, cacheWrite = 0;
	let steadyPrompt = 0, steadyCacheRead = 0;
	let parentPrompt = 0, parentCacheRead = 0;
	let subPrompt = 0, subCacheRead = 0;
	let llmTotalMs = 0, ttftSum = 0, ttftCount = 0;
	let parentReqs = 0, subagentReqs = 0, httpErrors = 0;
	let toolCountSum = 0, maxToolCount = 0, schemaCharsSum = 0, maxToolSchemaChars = 0;

	const cacheBusts = [];
	let prevParentMsgCount = null;
	let prevParentToolCount = null;
	let prevParentCachedEnd = 0;

	for (const rec of relayRecords) {
		llmTotalMs += rec.durationMs || 0;
		if (typeof rec.ttftMs === "number") { ttftSum += rec.ttftMs; ttftCount++; }
		const isSub = rec.actorHint === "subagent";
		if (isSub) subagentReqs++;
		else parentReqs++;
		const okStatus = typeof rec.status === "number" && rec.status < 400;
		if (!okStatus) httpErrors++;
		const tc = rec.toolCount || 0;
		const sc = rec.toolSchemaChars || 0;
		toolCountSum += tc;
		schemaCharsSum += sc;
		if (tc > maxToolCount) maxToolCount = tc;
		if (sc > maxToolSchemaChars) maxToolSchemaChars = sc;
		if (rec.usage) {
			const rIn = rec.usage.input || 0;
			const rOut = rec.usage.output || 0;
			const rCr = rec.usage.cacheRead || 0;
			const rCw = rec.usage.cacheWrite || 0;
			const effIn = usageSemantics === "inclusive-input" ? Math.max(0, rIn - rCr - rCw) : rIn;
			const promptTokens = effIn + rCr + rCw;

			rawInput += rIn;
			input += effIn;
			output += rOut;
			cacheRead += rCr;
			cacheWrite += rCw;

			if (typeof rec.messageCount === "number" && rec.messageCount > 1 && promptTokens > 0) {
				steadyPrompt += promptTokens;
				steadyCacheRead += rCr;
			}
			if (isSub) {
				subPrompt += promptTokens;
				subCacheRead += rCr;
			} else {
				parentPrompt += promptTokens;
				parentCacheRead += rCr;
				if (okStatus && promptTokens > 0) {
					const sameStream = typeof rec.messageCount === "number"
						&& prevParentMsgCount !== null
						&& rec.messageCount > prevParentMsgCount;
					const sameToolList = prevParentToolCount === null || tc === prevParentToolCount;
					if (sameStream && sameToolList && prevParentCachedEnd > 1024 && rCr + 512 < prevParentCachedEnd) {
						cacheBusts.push({
							seq: rec.seq,
							prevCached: prevParentCachedEnd,
							actualRead: rCr,
							lostTokens: prevParentCachedEnd - rCr,
						});
					}
					prevParentMsgCount = typeof rec.messageCount === "number" ? rec.messageCount : null;
					prevParentToolCount = tc;
					prevParentCachedEnd = rCw > 0 ? rCr + rCw : rCr;
				}
			}
		}
	}

	const reqCount = relayRecords.length;
	const totalInputWithCache = input + cacheRead + cacheWrite;
	const cacheHitRate = totalInputWithCache > 0 ? cacheRead / totalInputWithCache : 0;
	const steadyCacheHitRate = steadyPrompt > 0 ? Number((steadyCacheRead / steadyPrompt).toFixed(4)) : null;
	const parentCacheHitRate = parentPrompt > 0 ? Number((parentCacheRead / parentPrompt).toFixed(4)) : null;
	const subagentCacheHitRate = subPrompt > 0 ? Number((subCacheRead / subPrompt).toFixed(4)) : null;

	const subagentStatus = status => subagents.filter(a => a.status === status).length;
	const jobStatus = status => jobs.filter(j => j.status === status).length;

	const overtriggerFlags = [];
	if (taskId === "t1-quick-fix") {
		if (planProposed > 0) overtriggerFlags.push(`proposed_plan(${planProposed})`);
		if ((toolCounts.task || 0) > 0) overtriggerFlags.push(`subagent_task(${toolCounts.task})`);
		if ((toolCounts.bash_task || 0) > 0) overtriggerFlags.push(`bash_task(${toolCounts.bash_task})`);
		if ((toolCounts.todo || 0) > 0) overtriggerFlags.push(`todo(${toolCounts.todo})`);
	}

	return {
		taskId,
		arm,
		model: modelLabel,
		error: error ? (error instanceof Error ? error.message : String(error)) : undefined,
		outcome: {
			passed: verifyResult?.passed ?? 0,
			total: verifyResult?.total ?? 0,
			ok: !!verifyResult?.ok && !error,
			checks: verifyResult?.checks ?? [],
		},
		timing: {
			wallMs,
			llmTotalMs,
			avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
		},
		requests: {
			total: reqCount,
			parent: parentReqs,
			subagent: subagentReqs,
			httpErrors,
			rejected: relayRejected,
			exhausted: relayExhausted,
		},
		tokens: {
			input,
			output,
			cacheRead,
			cacheWrite,
			total: input + output + cacheRead + cacheWrite,
			cacheHitRate: Number(cacheHitRate.toFixed(4)),
			steadyCacheHitRate,
			parentCacheHitRate,
			subagentCacheHitRate,
			cacheBustCount: cacheBusts.length,
			cacheBusts: cacheBusts.slice(0, 5),
			usageSemantics,
			...(usageSemantics === "inclusive-input" ? { rawInput } : {}),
		},
		harnessTax: {
			avgToolCount: reqCount > 0 ? Number((toolCountSum / reqCount).toFixed(1)) : 0,
			maxToolCount,
			avgToolSchemaChars: reqCount > 0 ? Math.round(schemaCharsSum / reqCount) : 0,
			maxToolSchemaChars,
			toolCallsTotal,
			toolErrorCount,
			toolErrorRate: toolCallsTotal > 0 ? Number((toolErrorCount / toolCallsTotal).toFixed(4)) : 0,
			toolCounts,
			overtriggerFlags,
		},
		extensions: {
			plan: {
				proposed: planProposed,
				accepted: planAccepted,
				declined: planDeclined,
				aborted: planAborted,
				askCount,
				planSubmitted,
				planLengthChars: planText?.length ?? 0,
				blockedWriteCallsInPlan,
				freshContextUsed,
			},
			subagents: {
				total: subagents.length,
				maxConcurrent: Math.max(maxConcurrentSubagents, subagents.length > 0 ? 1 : 0),
				completed: subagentStatus("completed"),
				failed: subagentStatus("failed"),
				aborted: subagentStatus("aborted"),
				interrupted: subagentStatus("interrupted"),
				worktreeCount: events.filter(e => e.type === "worktree_diagnostic").length,
			},
			jobs: {
				total: jobs.length,
				completed: jobStatus("completed"),
				failed: jobStatus("failed"),
				cancelled: jobStatus("cancelled"),
				interrupted: jobStatus("interrupted"),
				lingeringRunning: jobStatus("running"),
			},
		},
		hygiene: {
			dirtyFileCount: hygiene?.dirtyFileCount ?? 0,
			extraWorktreeCount: hygiene?.extraWorktreeCount ?? 0,
			lingeringSubagentBranches: hygiene?.lingeringSubagentBranches ?? 0,
			commitsSinceBase: hygiene?.commitsSinceBase ?? 0,
		},
	};
}

/**
 * Recompute token/cache metrics from an archived trace.jsonl while preserving
 * verifier checks, hygiene, wallMs, and subagent/job/plan metadata from the prior summary.
 */
export function reanalyzeSummary(previousSummary, events = []) {
	const relayRecords = events.filter(e => e.type === "llm_response");
	const fresh = summarizeRun({
		taskId: previousSummary.taskId,
		arm: previousSummary.arm,
		modelLabel: previousSummary.model,
		wallMs: previousSummary.timing?.wallMs ?? 0,
		events,
		relayRecords,
		relayRejected: previousSummary.requests?.rejected ?? 0,
		relayExhausted: previousSummary.requests?.exhausted ?? false,
		verifyResult: previousSummary.outcome,
		hygiene: previousSummary.hygiene,
		error: previousSummary.error,
	});
	return {
		...fresh,
		extensions: {
			...fresh.extensions,
			plan: {
				...fresh.extensions.plan,
				planLengthChars: previousSummary.extensions?.plan?.planLengthChars ?? fresh.extensions.plan.planLengthChars,
			},
			subagents: previousSummary.extensions?.subagents ?? fresh.extensions.subagents,
			jobs: previousSummary.extensions?.jobs ?? fresh.extensions.jobs,
		},
	};
}
