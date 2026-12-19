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

	let input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
	let llmTotalMs = 0, ttftSum = 0, ttftCount = 0;
	let parentReqs = 0, subagentReqs = 0, httpErrors = 0;
	let toolCountSum = 0, maxToolCount = 0, schemaCharsSum = 0, maxToolSchemaChars = 0;

	for (const rec of relayRecords) {
		llmTotalMs += rec.durationMs || 0;
		if (typeof rec.ttftMs === "number") { ttftSum += rec.ttftMs; ttftCount++; }
		if (rec.actorHint === "subagent") subagentReqs++;
		else parentReqs++;
		if (typeof rec.status !== "number" || rec.status >= 400) httpErrors++;
		const tc = rec.toolCount || 0;
		const sc = rec.toolSchemaChars || 0;
		toolCountSum += tc;
		schemaCharsSum += sc;
		if (tc > maxToolCount) maxToolCount = tc;
		if (sc > maxToolSchemaChars) maxToolSchemaChars = sc;
		if (rec.usage) {
			input += rec.usage.input || 0;
			output += rec.usage.output || 0;
			cacheRead += rec.usage.cacheRead || 0;
			cacheWrite += rec.usage.cacheWrite || 0;
		}
	}

	const reqCount = relayRecords.length;
	const totalInputWithCache = input + cacheRead + cacheWrite;
	const cacheHitRate = totalInputWithCache > 0 ? cacheRead / totalInputWithCache : 0;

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
