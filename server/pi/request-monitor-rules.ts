import type {
	RequestAlert,
	RequestAlertCode,
	RequestAlertSeverity,
	RequestMonitorSummary,
	RequestRecord,
} from "../protocol.js";
import { planTools } from "./extensions/plan-state.js";
import { childTools } from "./extensions/subagents.js";
import {
	aggregateUsageTurns,
	detectCacheAnomalies,
	detectUsageSemantics,
	normalizeUsage,
	type UsageTurnSample,
} from "./usage-semantics.js";

/** Host-authoritative policy context passed into the Sentinel rules engine.
 *  Never derived solely from Worker self-reported strings. */
export interface MonitorPolicyContext {
	/** Authoritative allowed tools when the conversation is a restricted assistant. */
	restrictedAllowedTools?: ReadonlySet<string>;
	/** Whether SSH node association is active (for IDLE_HOST_TOOL_EXPOSED). */
	remoteAssociated?: boolean;
	/** Whether embedded browser global permission is granted. */
	browserAllowed?: boolean;
	/** Whether desktop control permission is granted. */
	desktopAllowed?: boolean;
	/** Calibrated built-in tool baseline for normal chat (default 13 tools / ~8.1 KB). */
	baselineToolsCount?: number;
	baselineToolSchemaChars?: number;
	/** Configured subagent max turns (for fanout threshold calibration). */
	subagentMaxTurns?: number;
}

const PLAN_ALLOWLIST = new Set<string>(planTools);
const SUBAGENT_ALLOWLIST = new Set<string>(childTools);
const DEFAULT_BASELINE_TOOLS = 13;
const DEFAULT_BASELINE_SCHEMA_CHARS = 8_500;
const SEVERITY_ORDER: Record<RequestAlertSeverity, number> = { error: 0, warn: 1, info: 2 };

function slowTtftThresholdMs(thinkingLevel?: string): number {
	switch (thinkingLevel) {
		case "high":
		case "xhigh":
		case "max":
			return 60_000;
		case "medium":
			return 25_000;
		default:
			return 15_000;
	}
}

function modelKeyFor(rec: RequestRecord): string | undefined {
	if (!rec.provider && !rec.model) return undefined;
	return `${rec.provider ?? ""}/${rec.model ?? ""}:${rec.thinkingLevel ?? ""}:${rec.cacheRetention ?? ""}`;
}

function isPrimaryConversationActor(actor: RequestRecord["actor"]): boolean {
	return actor === "parent-normal" || actor === "parent-plan";
}

function isUnattributedActor(actor: RequestRecord["actor"]): boolean {
	return actor === "compaction" || actor === "branch-summary" || actor === "unattributed";
}

function percentile95(values: number[]): number | null {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
	return Math.round(sorted[idx]);
}

const PREFIX_MUTATION_ERROR_TOKENS = 4096;

function pushAlert(
	alerts: RequestAlert[],
	code: RequestAlertCode,
	severity: RequestAlertSeverity,
	requestSeqs: number[],
	evidence?: Record<string, string | number | boolean>,
) {
	if (!requestSeqs.length) return;
	const uniqueSeqs = [...new Set(requestSeqs)].sort((a, b) => a - b);
	alerts.push({
		code,
		severity,
		requestSeqs: uniqueSeqs.slice(0, 20),
		count: uniqueSeqs.length,
		...(evidence ? { evidence } : {}),
	});
}

/**
 * Normalize usage across all records, compute session-wide KPIs, and evaluate all
 * 20 deterministic Harness Sentinel rules (strictly post-hoc observability; never a
 * replacement for runtime security enforcement).
 */
export function analyzeRequestRecords(
	rawRecords: readonly RequestRecord[],
	policy: MonitorPolicyContext = {},
): { records: RequestRecord[]; summary: RequestMonitorSummary; alerts: RequestAlert[] } {
	const semanticsSamples: UsageTurnSample[] = rawRecords.map(rec => ({
		seq: rec.seq,
		usage: rec.rawUsage ?? rec.usage,
		usageSource: rec.usageSource,
		status: rec.attempts.at(-1)?.httpStatus,
		messageCount: rec.logicalMessageCount,
		actorKey: rec.actorKey,
		toolCount: rec.logicalToolsCount,
		toolsHash: rec.toolsHash,
		systemHash: rec.systemHash,
		prefixMutated: rec.prefixMutated,
		modelKey: modelKeyFor(rec),
		ttlMs: rec.ttlMs,
		timestamp: rec.startedAt,
		isCacheWarm: rec.actor === "cache-warm",
		prefixReset: rec.prefixReset,
	}));

	const usageSemantics = detectUsageSemantics(semanticsSamples);

	// Re-normalize every record's usage consistently with the run-level semantics
	const records: RequestRecord[] = rawRecords.map(rec => {
		const base = rec.rawUsage ?? rec.usage;
		const norm = normalizeUsage(base, usageSemantics);
		return {
			...rec,
			usage: norm,
			turnCacheHitRate: norm.promptTokens > 0 ? Number((norm.cacheRead / norm.promptTokens).toFixed(4)) : null,
		};
	});

	const agg = aggregateUsageTurns(semanticsSamples, usageSemantics);
	const rawDenom = agg.rawInput + agg.cacheRead + agg.cacheWrite;
	const rawCacheHitRate = rawDenom > 0 ? Number((agg.cacheRead / rawDenom).toFixed(4)) : 0;

	// Split cache anomalies on main + subagent + assistant streams (never on unattributed rows)
	const anomalySamples = semanticsSamples.filter((_s, idx) => !isUnattributedActor(records[idx].actor));
	const { busts, ttlExpirations } = detectCacheAnomalies(anomalySamples, usageSemantics);

	let parentRequests = 0, planRequests = 0, subagentRequests = 0, cacheWarmRequests = 0, unattributedRequests = 0;
	let parentPrompt = 0, parentCacheRead = 0, subPrompt = 0, subCacheRead = 0;
	let cost = 0, httpErrors = 0, totalRetries = 0;
	let toolCallsTotal = 0, toolErrorCount = 0;
	const ttfts: number[] = [];
	const durations: number[] = [];
	const speeds: number[] = [];
	const toolCounts: number[] = [];
	const schemaChars: number[] = [];

	// Rule collectors
	const prefixMutatedSeqs: number[] = [];
	// Cached prompt tokens each mutation forfeited; undefined when the provider never reports cache reads.
	const prefixMutationLosses: (number | undefined)[] = [];
	const cacheObserved = records.some(r => r.usage.cacheRead > 0);
	const tailSyntheticSeqs: number[] = [];
	const systemDriftSeqs: number[] = [];
	const toolsMutationSeqs: number[] = [];
	const usageMissingSeqs: number[] = [];
	const planLeakSeqs: number[] = [];
	const planLeakNames = new Set<string>();
	const subagentLeakSeqs: number[] = [];
	const subagentLeakNames = new Set<string>();
	const restrictedLeakSeqs: number[] = [];
	const restrictedLeakNames = new Set<string>();
	const idleHostSeqs: number[] = [];
	const idleHostNames = new Set<string>();
	const highTaxSeqs: number[] = [];
	let maxTaxTools = 0, maxTaxChars = 0;
	const httpErrorSeqs: number[] = [];
	let lastHttpStatus = 0;
	const retryStormSeqs: number[] = [];
	const slowTtftSeqs: number[] = [];
	let maxTtft = 0;
	const contextSpikeSeqs: number[] = [];
	let maxContextJump = 0;
	const sdkDiagSeqs: number[] = [];
	const sdkDiagTypes = new Set<string>();

	const maxToolsThreshold = Math.max(28, (policy.baselineToolsCount ?? DEFAULT_BASELINE_TOOLS) + 15);
	const maxSchemaThreshold = Math.max(32_768, (policy.baselineToolSchemaChars ?? DEFAULT_BASELINE_SCHEMA_CHARS) * 3);

	const prevPromptByActor = new Map<string, number>();
	let consecutiveToolFailures = 0;
	let lastFailedToolName = "";
	const toolLoopSeqs: number[] = [];
	let toolLoopName = "";

	for (const rec of records) {
		const actorPrevPrompt = prevPromptByActor.get(rec.actorKey);
		cost += rec.cost ?? 0;
		if (rec.actor === "parent-normal") parentRequests++;
		else if (rec.actor === "parent-plan") { parentRequests++; planRequests++; }
		else if (rec.actor === "subagent") subagentRequests++;
		else if (rec.actor === "cache-warm") cacheWarmRequests++;
		else if (isUnattributedActor(rec.actor)) unattributedRequests++;

		if (isPrimaryConversationActor(rec.actor)) {
			parentPrompt += rec.usage.promptTokens;
			parentCacheRead += rec.usage.cacheRead;
		} else if (rec.actor === "subagent") {
			subPrompt += rec.usage.promptTokens;
			subCacheRead += rec.usage.cacheRead;
		}

		if (typeof rec.ttftMs === "number" && rec.ttftMs >= 0) {
			ttfts.push(rec.ttftMs);
			if (rec.ttftMs > slowTtftThresholdMs(rec.thinkingLevel)) {
				slowTtftSeqs.push(rec.seq);
				if (rec.ttftMs > maxTtft) maxTtft = rec.ttftMs;
			}
		}
		if (typeof rec.durationMs === "number" && rec.durationMs >= 0) durations.push(rec.durationMs);
		if (typeof rec.tokensPerSecond === "number" && rec.tokensPerSecond > 0) speeds.push(rec.tokensPerSecond);
		if (typeof rec.logicalToolsCount === "number") toolCounts.push(rec.logicalToolsCount);
		if (typeof rec.logicalToolSchemaChars === "number") schemaChars.push(rec.logicalToolSchemaChars);

		const attemptCount = rec.attempts.length;
		if (attemptCount > 1) {
			totalRetries += attemptCount - 1;
			if (attemptCount >= 3) retryStormSeqs.push(rec.seq);
		}
		const hasAttemptErr = rec.attempts.some(a =>
			(typeof a.httpStatus === "number" && a.httpStatus >= 400) || a.outcome === "http_error" || a.outcome === "stream_error",
		);
		if (hasAttemptErr || rec.stopReason === "error") {
			httpErrors++;
			httpErrorSeqs.push(rec.seq);
			const errStatus = rec.attempts.findLast(a => typeof a.httpStatus === "number" && a.httpStatus >= 400)?.httpStatus;
			if (errStatus) lastHttpStatus = errStatus;
		}

		// Tool call error tracking
		if (rec.toolCalls?.length) {
			for (const tc of rec.toolCalls) {
				toolCallsTotal++;
				if (tc.isError) {
					toolErrorCount++;
					if (tc.name === lastFailedToolName) consecutiveToolFailures++;
					else { lastFailedToolName = tc.name; consecutiveToolFailures = 1; }
					if (consecutiveToolFailures >= 3) {
						toolLoopSeqs.push(rec.seq);
						toolLoopName = tc.name;
					}
				} else {
					consecutiveToolFailures = 0;
					lastFailedToolName = "";
				}
			}
		}

		// Diagnostics (#20)
		if (rec.diagnostics?.length) {
			sdkDiagSeqs.push(rec.seq);
			for (const d of rec.diagnostics) sdkDiagTypes.add(d.type);
		}

		// Usage missing (#8): completed non-error reply with zero reported tokens
		if (
			rec.actor !== "cache-warm"
			&& !isUnattributedActor(rec.actor)
			&& rec.stopReason && rec.stopReason !== "error" && rec.stopReason !== "aborted"
			&& rec.usage.promptTokens === 0 && rec.usage.output === 0
		) {
			usageMissingSeqs.push(rec.seq);
		}

		// Context growth spike (#18)
		if (!isUnattributedActor(rec.actor) && rec.actor !== "cache-warm" && rec.usage.promptTokens > 0) {
			const prevPrompt = prevPromptByActor.get(rec.actorKey);
			if (prevPrompt !== undefined && !rec.prefixReset) {
				const delta = rec.usage.promptTokens - prevPrompt;
				if (delta > 25_000) {
					contextSpikeSeqs.push(rec.seq);
					if (delta > maxContextJump) maxContextJump = delta;
				}
			}
			prevPromptByActor.set(rec.actorKey, rec.usage.promptTokens);
		}

		// Hook / payload-dependent rules (only evaluated when hook structure was captured)
		if (rec.source === "hook" && rec.actor !== "cache-warm") {
			if (rec.prefixMutated && !rec.prefixReset) {
				prefixMutatedSeqs.push(rec.seq);
				prefixMutationLosses.push(cacheObserved && actorPrevPrompt !== undefined
					? Math.max(0, actorPrevPrompt - rec.usage.cacheRead) : undefined);
			}
			if (rec.systemChanged && !rec.prefixReset) systemDriftSeqs.push(rec.seq);
			if (rec.toolsChanged && !rec.prefixReset) toolsMutationSeqs.push(rec.seq);

			// #3 Ephemeral tail injection on cache_control breakpoint (Anthropic structure known)
			if (rec.structureKnown && rec.syntheticMessages?.some(m => m.isTail)) {
				const hasLastMsgBreakpoint = rec.cacheBreakpoints?.some(
					bp => bp.target === "message" && typeof rec.logicalMessageCount === "number" && bp.messageIndex === rec.logicalMessageCount - 1,
				);
				if (hasLastMsgBreakpoint || !rec.cacheBreakpoints?.length) {
					tailSyntheticSeqs.push(rec.seq);
				}
			}

			// Tool list leak & tax checks
			const toolNames = rec.tools?.map(t => t.name) ?? [];
			if (toolNames.length) {
				if (rec.actor === "parent-plan") {
					const leaked = toolNames.filter(n => !PLAN_ALLOWLIST.has(n));
					if (leaked.length) {
						planLeakSeqs.push(rec.seq);
						for (const n of leaked) planLeakNames.add(n);
					}
				} else if (rec.actor === "subagent") {
					const leaked = toolNames.filter(n => !SUBAGENT_ALLOWLIST.has(n));
					if (leaked.length) {
						subagentLeakSeqs.push(rec.seq);
						for (const n of leaked) subagentLeakNames.add(n);
					}
				} else if (rec.actor === "wiki" || rec.actor === "ssh" || rec.actor === "playground") {
					if (policy.restrictedAllowedTools) {
						const leaked = toolNames.filter(n => !policy.restrictedAllowedTools!.has(n));
						if (leaked.length) {
							restrictedLeakSeqs.push(rec.seq);
							for (const n of leaked) restrictedLeakNames.add(n);
						}
					}
				} else if (rec.actor === "parent-normal") {
					const idle: string[] = [];
					if (policy.remoteAssociated === false && toolNames.includes("remote_exec")) idle.push("remote_exec");
					if (policy.browserAllowed === false && toolNames.includes("embedded_browser")) idle.push("embedded_browser");
					if (policy.desktopAllowed === false) {
						for (const n of toolNames) if (n.startsWith("desktop_")) idle.push(n);
					}
					if (idle.length) {
						idleHostSeqs.push(rec.seq);
						for (const n of idle) idleHostNames.add(n);
					}
				}
			}

			const tc = rec.logicalToolsCount ?? toolNames.length;
			const sc = rec.logicalToolSchemaChars ?? 0;
			if (tc > maxToolsThreshold || sc > maxSchemaThreshold) {
				highTaxSeqs.push(rec.seq);
				if (tc > maxTaxTools) maxTaxTools = tc;
				if (sc > maxTaxChars) maxTaxChars = sc;
			}
		}
	}

	const alerts: RequestAlert[] = [];

	// 1. CACHE_PREFIX_BUST (strictly mutually exclusive with #6 CACHE_TTL_EXPIRED)
	if (busts.length) {
		const totalLost = busts.reduce((s, b) => s + b.lostTokens, 0);
		// A verified-identical prefix means the provider evicted early; the harness cannot fix that, so it is not an error.
		const providerSide = busts.every(b => b.prefixVerified);
		pushAlert(alerts, "CACHE_PREFIX_BUST", providerSide ? "warn" : "error", busts.map(b => b.seq), {
			...(providerSide ? { providerSide: true } : {}),
			bustCount: busts.length,
			lostTokens: totalLost,
			firstPrevCached: busts[0].prevCached,
			firstActualRead: busts[0].actualRead,
		});
	}
	// 2. PREFIX_MUTATED_MID_SESSION
	// Small rewrites near the tail cost little cache; only escalate when the loss is large or unknown.
	if (prefixMutatedSeqs.length) {
		const known = prefixMutationLosses.every(l => l !== undefined);
		const lostTokens = prefixMutationLosses.reduce<number>((sum, l) => sum + (l ?? 0), 0);
		pushAlert(alerts, "PREFIX_MUTATED_MID_SESSION", !known || lostTokens >= PREFIX_MUTATION_ERROR_TOKENS ? "error" : "warn",
			prefixMutatedSeqs, known ? { lostTokens } : undefined);
	}
	// 3. EPHEMERAL_TAIL_INJECTION
	pushAlert(alerts, "EPHEMERAL_TAIL_INJECTION", "warn", tailSyntheticSeqs);
	// 4. SYSTEM_PROMPT_DRIFT
	pushAlert(alerts, "SYSTEM_PROMPT_DRIFT", "warn", systemDriftSeqs);
	// 5. TOOLS_SCHEMA_MUTATION
	pushAlert(alerts, "TOOLS_SCHEMA_MUTATION", "warn", toolsMutationSeqs);
	// 6. CACHE_TTL_EXPIRED
	if (ttlExpirations.length) {
		pushAlert(alerts, "CACHE_TTL_EXPIRED", "info", ttlExpirations.map(e => e.seq), {
			ttlMs: ttlExpirations[0].ttlMs,
			maxElapsedMs: Math.max(...ttlExpirations.map(e => e.elapsedMs)),
			...(ttlExpirations.some(e => e.ttlAssumed) ? { ttlAssumed: true } : {}),
		});
	}
	// 7. INCLUSIVE_INPUT_TOKENS
	if (usageSemantics === "inclusive-input") {
		const cachedSeqs = records.filter(r => r.usage.cacheRead + r.usage.cacheWrite > 0).map(r => r.seq);
		pushAlert(alerts, "INCLUSIVE_INPUT_TOKENS", "info", cachedSeqs, {
			normalizedHitPct: Math.round(agg.cacheHitRate * 100),
			rawHitPct: Math.round(rawCacheHitRate * 100),
		});
	}
	// 8. USAGE_MISSING
	pushAlert(alerts, "USAGE_MISSING", "warn", usageMissingSeqs);
	// 9. PLAN_MODE_WRITE_TOOL_LEAK
	pushAlert(alerts, "PLAN_MODE_WRITE_TOOL_LEAK", "error", planLeakSeqs, {
		tools: [...planLeakNames].slice(0, 8).join(", "),
	});
	// 10. SUBAGENT_TOOL_LEAK
	pushAlert(alerts, "SUBAGENT_TOOL_LEAK", "error", subagentLeakSeqs, {
		tools: [...subagentLeakNames].slice(0, 8).join(", "),
	});
	// 11. RESTRICTED_TOOL_LEAK
	pushAlert(alerts, "RESTRICTED_TOOL_LEAK", "error", restrictedLeakSeqs, {
		tools: [...restrictedLeakNames].slice(0, 8).join(", "),
	});
	// 12. IDLE_HOST_TOOL_EXPOSED
	pushAlert(alerts, "IDLE_HOST_TOOL_EXPOSED", "warn", idleHostSeqs, {
		tools: [...idleHostNames].join(", "),
	});
	// 13. HIGH_TOOL_SCHEMA_TAX
	pushAlert(alerts, "HIGH_TOOL_SCHEMA_TAX", "warn", highTaxSeqs, {
		maxTools: maxTaxTools,
		maxSchemaChars: maxTaxChars,
	});
	// 14. TOOL_ERROR_LOOP
	const toolErrorRate = toolCallsTotal > 0 ? toolErrorCount / toolCallsTotal : 0;
	if (toolLoopSeqs.length || (toolCallsTotal >= 6 && toolErrorRate > 0.35)) {
		const errSeqs = toolLoopSeqs.length
			? toolLoopSeqs
			: records.filter(r => r.toolCalls?.some(tc => tc.isError)).map(r => r.seq);
		pushAlert(alerts, "TOOL_ERROR_LOOP", "warn", errSeqs, {
			toolErrorCount,
			toolCallsTotal,
			errorRatePct: Math.round(toolErrorRate * 100),
			...(toolLoopName ? { repeatedTool: toolLoopName } : {}),
		});
	}
	// 15. PROVIDER_HTTP_ERROR
	pushAlert(alerts, "PROVIDER_HTTP_ERROR", "error", httpErrorSeqs, {
		...(lastHttpStatus ? { lastStatus: lastHttpStatus } : {}),
	});
	// 16. RETRY_STORM
	if (retryStormSeqs.length || totalRetries >= 4) {
		const seqs = retryStormSeqs.length
			? retryStormSeqs
			: records.filter(r => r.attempts.length > 1).map(r => r.seq);
		pushAlert(alerts, "RETRY_STORM", "warn", seqs, { totalRetries });
	}
	// 17. SLOW_TTFT
	pushAlert(alerts, "SLOW_TTFT", "warn", slowTtftSeqs, { maxTtftMs: Math.round(maxTtft) });
	// 18. CONTEXT_GROWTH_SPIKE
	pushAlert(alerts, "CONTEXT_GROWTH_SPIKE", "warn", contextSpikeSeqs, { maxJumpTokens: maxContextJump });
	// 19. SUBAGENT_TURN_FANOUT
	const fanoutFloor = Math.max(25, Math.round((policy.subagentMaxTurns ?? 40) * 0.6));
	if (subagentRequests > fanoutFloor && parentRequests > 0 && subagentRequests > parentRequests * 3) {
		const subSeqs = records.filter(r => r.actor === "subagent").map(r => r.seq);
		pushAlert(alerts, "SUBAGENT_TURN_FANOUT", "warn", subSeqs, {
			subagentRequests,
			parentRequests,
		});
	}
	// 20. SDK_DIAGNOSTIC_EMITTED
	pushAlert(alerts, "SDK_DIAGNOSTIC_EMITTED", "info", sdkDiagSeqs, {
		types: [...sdkDiagTypes].slice(0, 6).join(", "),
	});

	alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.code.localeCompare(b.code));

	const alertCounts = { error: 0, warn: 0, info: 0 };
	for (const alert of alerts) alertCounts[alert.severity]++;

	const avg = (arr: number[]) => arr.length ? Math.round(arr.reduce((s, v) => s + v, 0) / arr.length) : null;

	const summary: RequestMonitorSummary = {
		totalRequests: records.length,
		parentRequests,
		planRequests,
		subagentRequests,
		cacheWarmRequests,
		unattributedRequests,
		httpErrors,
		totalRetries,
		usageSemantics,
		tokens: {
			input: agg.input,
			rawInput: agg.rawInput,
			output: agg.output,
			cacheRead: agg.cacheRead,
			cacheWrite: agg.cacheWrite,
			promptTokens: agg.promptTokens,
			total: agg.total,
		},
		cost: Number(cost.toFixed(6)),
		cacheHitRate: agg.cacheHitRate,
		rawCacheHitRate,
		steadyCacheHitRate: agg.steadyCacheHitRate,
		parentCacheHitRate: parentPrompt > 0 ? Number((parentCacheRead / parentPrompt).toFixed(4)) : null,
		subagentCacheHitRate: subPrompt > 0 ? Number((subCacheRead / subPrompt).toFixed(4)) : null,
		cacheBustCount: busts.length,
		ttlExpirationCount: ttlExpirations.length,
		avgTtftMs: avg(ttfts),
		p95TtftMs: percentile95(ttfts),
		avgDurationMs: avg(durations),
		avgTokensPerSecond: speeds.length ? Number((speeds.reduce((s, v) => s + v, 0) / speeds.length).toFixed(1)) : null,
		avgToolsCount: toolCounts.length ? Number((toolCounts.reduce((s, v) => s + v, 0) / toolCounts.length).toFixed(1)) : null,
		maxToolsCount: toolCounts.length ? Math.max(...toolCounts) : 0,
		avgToolSchemaChars: avg(schemaChars),
		maxToolSchemaChars: schemaChars.length ? Math.max(...schemaChars) : 0,
		toolCallsTotal,
		toolErrorCount,
		toolErrorRate: toolCallsTotal > 0 ? Number(toolErrorRate.toFixed(4)) : 0,
		alertCounts,
	};

	return { records, summary, alerts };
}
