/**
 * Shared prompt-cache usage normalization and anomaly detection.
 *
 * Pure zero-dependency TypeScript using erasable syntax only so it runs directly
 * in Node (>=22.19), Vitest, Vite/Web, compiled dist/server, and eval scripts
 * as a single source of truth across UsagePopover, Request Monitor, and evals.
 */

export interface TokenUsageLike {
	input: number;
	output?: number;
	cacheRead: number;
	cacheWrite: number;
}

export type UsageSemantics = "standard" | "inclusive-input";

export interface NormalizedUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	promptTokens: number;
	totalTokens: number;
}

export interface UsageTurnSample {
	seq?: number;
	usage?: TokenUsageLike;
	usageSource?: string;
	status?: number;
	messageCount?: number;
	actorKey?: string;
	toolCount?: number;
	toolsHash?: string;
	systemHash?: string;
	prefixMutated?: boolean;
	/** Combined key covering provider + model + thinkingLevel + cacheRetention. */
	modelKey?: string;
	/** Prompt cache TTL in milliseconds from Pi SDK `getPromptCacheTtlMs()`. */
	ttlMs?: number;
	/** Epoch milliseconds when the request started/completed. */
	timestamp?: number;
	/** True when this request was an SDK cache-warming replay (refreshes TTL). */
	isCacheWarm?: boolean;
	/** True when compaction, branch switch, or new session reset the conversation prefix. */
	prefixReset?: boolean;
}

export interface CacheBustRecord {
	seq: number;
	prevCached: number;
	actualRead: number;
	lostTokens: number;
	actorKey?: string;
	/** Message, system and tool prefixes were hash-verified unchanged, so the provider dropped the cache on its own. */
	prefixVerified?: boolean;
}

export interface CacheTtlExpirationRecord {
	seq: number;
	prevCached: number;
	actualRead: number;
	lostTokens: number;
	elapsedMs: number;
	ttlMs: number;
	/** True when the model exposes no prompt-cache TTL and the shortest common TTL was assumed. */
	ttlAssumed?: boolean;
	actorKey?: string;
}

/**
 * Shortest prompt-cache TTL among supported providers (Anthropic `short` = 5 min). Custom gateway
 * models often lack `promptCache` metadata; without a fallback every long idle gap (e.g. a parent
 * waiting on subagents) would be misreported as an error-level prefix bust.
 */
export const ASSUMED_PROMPT_CACHE_TTL_MS = 300_000;

export interface CacheAnomalyAnalysis {
	busts: CacheBustRecord[];
	ttlExpirations: CacheTtlExpirationRecord[];
}

/**
 * Detect Anthropic-compatible proxies (e.g. gateways wrapping Moonshot/Kimi) that report
 * OpenAI-style inclusive `input_tokens` (already containing cacheRead + cacheWrite).
 *
 * Requires >=2 successful cached turns with explicit cache writes and consistent small
 * block-alignment remainders so standard Anthropic/DeepSeek runs and minimal fixtures
 * are never misclassified.
 */
export function detectUsageSemantics(records: readonly UsageTurnSample[] = []): UsageSemantics {
	const withCache = records.filter(rec => {
		if (!rec?.usage || rec.usageSource === "openai") return false;
		if (typeof rec.status === "number" && rec.status >= 400) return false;
		return (rec.usage.cacheRead || 0) + (rec.usage.cacheWrite || 0) > 0;
	});
	if (withCache.length < 2) return "standard";
	if (!withCache.some(rec => (rec.usage!.cacheWrite || 0) > 0)) return "standard";
	const allInclusive = withCache.every(rec => {
		const cr = rec.usage!.cacheRead || 0;
		const cw = rec.usage!.cacheWrite || 0;
		const rawIn = rec.usage!.input || 0;
		const slack = rawIn - (cr + cw);
		return slack >= 0 && slack <= Math.max(512, (cr + cw) * 0.25);
	});
	return allInclusive ? "inclusive-input" : "standard";
}

export function normalizeUsage(usage: TokenUsageLike, semantics: UsageSemantics = "standard"): NormalizedUsage {
	const rawIn = Math.max(0, usage.input || 0);
	const output = Math.max(0, usage.output || 0);
	const cacheRead = Math.max(0, usage.cacheRead || 0);
	const cacheWrite = Math.max(0, usage.cacheWrite || 0);
	const input = semantics === "inclusive-input" ? Math.max(0, rawIn - cacheRead - cacheWrite) : rawIn;
	const promptTokens = input + cacheRead + cacheWrite;
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		promptTokens,
		totalTokens: promptTokens + output,
	};
}

/** Fraction in [0, 1] of prompt input served from cache, or null when no prompt tokens exist. */
export function cacheHitRate(usage: TokenUsageLike, semantics: UsageSemantics = "standard"): number | null {
	const norm = normalizeUsage(usage, semantics);
	return norm.promptTokens > 0 ? norm.cacheRead / norm.promptTokens : null;
}

/** Rounded percentage [0..100] of prompt input served from cache, shared with UsagePopover. */
export function cacheHitPercent(usage: TokenUsageLike, semantics: UsageSemantics = "standard"): number | null {
	const rate = cacheHitRate(usage, semantics);
	return rate === null ? null : Math.round(rate * 100);
}

/**
 * Aggregate normalized prompt & cache totals across a sequence of turns, returning both
 * overall and steady-state (turn >= 2 per actor stream) cache hit rates.
 */
export function aggregateUsageTurns(records: readonly UsageTurnSample[], semantics?: UsageSemantics) {
	const resolvedSemantics = semantics ?? detectUsageSemantics(records);
	let input = 0, rawInput = 0, output = 0, cacheRead = 0, cacheWrite = 0;
	let steadyPrompt = 0, steadyCacheRead = 0;
	const seenActors = new Set<string>();

	for (const rec of records) {
		if (!rec?.usage) continue;
		const rIn = Math.max(0, rec.usage.input || 0);
		const norm = normalizeUsage(rec.usage, resolvedSemantics);
		rawInput += rIn;
		input += norm.input;
		output += norm.output;
		cacheRead += norm.cacheRead;
		cacheWrite += norm.cacheWrite;

		if (rec.isCacheWarm || norm.promptTokens <= 0) continue;
		const actor = rec.actorKey ?? "parent";
		const isSteady = typeof rec.messageCount === "number"
			? rec.messageCount > 1
			: seenActors.has(actor);
		seenActors.add(actor);
		if (isSteady) {
			steadyPrompt += norm.promptTokens;
			steadyCacheRead += norm.cacheRead;
		}
	}

	const promptTokens = input + cacheRead + cacheWrite;
	const hitRate = promptTokens > 0 ? cacheRead / promptTokens : 0;
	const steadyHitRate = steadyPrompt > 0 ? steadyCacheRead / steadyPrompt : null;

	return {
		usageSemantics: resolvedSemantics,
		input,
		rawInput,
		output,
		cacheRead,
		cacheWrite,
		promptTokens,
		total: promptTokens + output,
		cacheHitRate: Number(hitRate.toFixed(4)),
		steadyCacheHitRate: steadyHitRate === null ? null : Number(steadyHitRate.toFixed(4)),
	};
}

/**
 * Classify prefix cache regressions into strictly mutually exclusive buckets:
 *  - `ttlExpirations`: expected expiry when elapsed time since the last cache touch
 *    (including SDK cache warming replays) reached >= 90% of `ttlMs` and no prefix/system/tool
 *    mutation was observed.
 *  - `busts`: unexpected prefix regression on an otherwise continuous stream with unchanged
 *    (provider, model, thinkingLevel, cacheRetention) and unchanged tools.
 */
export function detectCacheAnomalies(
	records: readonly UsageTurnSample[],
	semantics?: UsageSemantics,
): CacheAnomalyAnalysis {
	const resolvedSemantics = semantics ?? detectUsageSemantics(records);
	const busts: CacheBustRecord[] = [];
	const ttlExpirations: CacheTtlExpirationRecord[] = [];

	interface ActorBaseline {
		msgCount: number | null;
		toolCount: number | null;
		toolsHash?: string;
		systemHash?: string;
		modelKey?: string;
		cachedEnd: number;
		lastTouchAt?: number;
		ttlMs?: number;
	}
	const baselines = new Map<string, ActorBaseline>();

	for (let i = 0; i < records.length; i++) {
		const rec = records[i];
		if (!rec?.usage) continue;
		if (typeof rec.status === "number" && rec.status >= 400) continue;
		const norm = normalizeUsage(rec.usage, resolvedSemantics);
		if (norm.promptTokens <= 0) continue;

		const actor = rec.actorKey ?? "parent";
		const prev = baselines.get(actor);

		// Cache warming touches refresh the TTL clock without acting as a new user turn.
		if (rec.isCacheWarm) {
			if (prev && typeof rec.timestamp === "number") {
				prev.lastTouchAt = rec.timestamp;
			}
			continue;
		}

		const curCachedEnd = norm.cacheWrite > 0 ? norm.cacheRead + norm.cacheWrite : norm.cacheRead;
		const sameModel = !prev?.modelKey || !rec.modelKey || prev.modelKey === rec.modelKey;
		const sameTools = prev
			? (prev.toolsHash && rec.toolsHash
				? prev.toolsHash === rec.toolsHash
				: prev.toolCount === null || rec.toolCount === undefined || prev.toolCount === rec.toolCount)
			: true;
		const sameStream = !!prev
			&& !rec.prefixReset
			&& (typeof rec.messageCount === "number" && prev.msgCount !== null
				? rec.messageCount > prev.msgCount
				: true);

		if (prev && sameStream && sameModel && sameTools && prev.cachedEnd > 1024 && norm.cacheRead + 512 < prev.cachedEnd) {
			const knownTtlMs = rec.ttlMs ?? prev.ttlMs;
			const ttlAssumed = typeof knownTtlMs !== "number" || knownTtlMs <= 0;
			const ttlMs = ttlAssumed ? ASSUMED_PROMPT_CACHE_TTL_MS : knownTtlMs;
			const elapsedMs = typeof rec.timestamp === "number" && typeof prev.lastTouchAt === "number"
				? Math.max(0, rec.timestamp - prev.lastTouchAt)
				: undefined;
			const systemStable = !prev.systemHash || !rec.systemHash || prev.systemHash === rec.systemHash;
			const noObservedMutation = !rec.prefixMutated && systemStable;
			const isTtlExpired = noObservedMutation
				&& typeof elapsedMs === "number" && elapsedMs >= ttlMs * 0.9;

			const lostTokens = prev.cachedEnd - norm.cacheRead;
			const seq = rec.seq ?? i + 1;
			if (isTtlExpired) {
				ttlExpirations.push({
					seq,
					prevCached: prev.cachedEnd,
					actualRead: norm.cacheRead,
					lostTokens,
					elapsedMs,
					ttlMs,
					...(ttlAssumed ? { ttlAssumed: true } : {}),
					actorKey: actor,
				});
			} else {
				const prefixVerified = rec.prefixMutated === false && !!prev.systemHash && prev.systemHash === rec.systemHash
					&& !!prev.toolsHash && prev.toolsHash === rec.toolsHash;
				busts.push({
					seq,
					prevCached: prev.cachedEnd,
					actualRead: norm.cacheRead,
					lostTokens,
					actorKey: actor,
					...(prefixVerified ? { prefixVerified: true } : {}),
				});
			}
		}

		baselines.set(actor, {
			msgCount: typeof rec.messageCount === "number" ? rec.messageCount : null,
			toolCount: typeof rec.toolCount === "number" ? rec.toolCount : null,
			toolsHash: rec.toolsHash,
			systemHash: rec.systemHash,
			modelKey: rec.modelKey,
			cachedEnd: curCachedEnd,
			lastTouchAt: typeof rec.timestamp === "number" ? rec.timestamp : prev?.lastTouchAt,
			ttlMs: rec.ttlMs ?? prev?.ttlMs,
		});
	}

	return { busts, ttlExpirations };
}
