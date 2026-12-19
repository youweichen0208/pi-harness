import { describe, expect, it } from "vitest";
import {
	aggregateUsageTurns,
	cacheHitPercent,
	cacheHitRate,
	detectCacheAnomalies,
	detectUsageSemantics,
	normalizeUsage,
	type UsageTurnSample,
} from "../../server/pi/usage-semantics.js";
import { sessionCacheHitSummary } from "../../web/src/usage-metrics.js";

describe("usage-semantics", () => {
	it("detects inclusive-input Anthropic proxies without misclassifying standard Anthropic, DeepSeek or single-turn fixtures", () => {
		const kimi: UsageTurnSample[] = [
			{ seq: 1, status: 200, usageSource: "anthropic", usage: { input: 1513, output: 183, cacheRead: 0, cacheWrite: 1280 } },
			{ seq: 2, status: 200, usageSource: "anthropic", usage: { input: 1954, output: 173, cacheRead: 1280, cacheWrite: 512 } },
			{ seq: 3, status: 200, usageSource: "anthropic", usage: { input: 5027, output: 239, cacheRead: 4608, cacheWrite: 256 } },
		];
		expect(detectUsageSemantics(kimi)).toBe("inclusive-input");

		const qwen: UsageTurnSample[] = [
			{ seq: 1, status: 200, usageSource: "anthropic", usage: { input: 6, output: 100, cacheRead: 0, cacheWrite: 5166 } },
			{ seq: 2, status: 200, usageSource: "anthropic", usage: { input: 7, output: 80, cacheRead: 5166, cacheWrite: 1076 } },
		];
		expect(detectUsageSemantics(qwen)).toBe("standard");

		const deepseek: UsageTurnSample[] = [
			{ seq: 1, status: 200, usageSource: "anthropic", usage: { input: 3355, output: 100, cacheRead: 0, cacheWrite: 0 } },
			{ seq: 2, status: 200, usageSource: "anthropic", usage: { input: 763, output: 50, cacheRead: 3456, cacheWrite: 0 } },
			{ seq: 3, status: 200, usageSource: "anthropic", usage: { input: 271, output: 50, cacheRead: 4224, cacheWrite: 0 } },
		];
		expect(detectUsageSemantics(deepseek)).toBe("standard");

		// OpenAI records are already normalized by relay/SDK and must not be re-subtracted
		const openai: UsageTurnSample[] = [
			{ seq: 1, status: 200, usageSource: "openai", usage: { input: 1000, output: 100, cacheRead: 500, cacheWrite: 500 } },
			{ seq: 2, status: 200, usageSource: "openai", usage: { input: 1000, output: 100, cacheRead: 500, cacheWrite: 500 } },
		];
		expect(detectUsageSemantics(openai)).toBe("standard");

		// Single-turn fixture with cacheWrite=0 remains standard
		expect(detectUsageSemantics([{ usage: { input: 500, output: 100, cacheRead: 500, cacheWrite: 0 } }])).toBe("standard");
	});

	it("normalizes usage and aligns UsagePopover sessionCacheHitSummary with aggregateUsageTurns", () => {
		const kimiTurns = [
			{ role: "assistant", usage: { input: 1513, output: 183, cacheRead: 0, cacheWrite: 1280 } },
			{ role: "assistant", usage: { input: 1954, output: 173, cacheRead: 1280, cacheWrite: 512 } },
			{ role: "assistant", usage: { input: 5027, output: 239, cacheRead: 4608, cacheWrite: 256 } },
		];
		const agg = aggregateUsageTurns(kimiTurns.map((m, i) => ({ seq: i + 1, usage: m.usage, actorKey: "parent" })));
		const popover = sessionCacheHitSummary(kimiTurns);
		expect(agg.usageSemantics).toBe("inclusive-input");
		expect(popover.semantics).toBe("inclusive-input");
		expect(agg.promptTokens).toBe(1513 + 1954 + 5027);
		expect(popover.percent).toBe(Math.round(agg.cacheHitRate * 100));
		expect(agg.steadyCacheHitRate).toBeCloseTo((1280 + 4608) / (1954 + 5027), 4);
		expect(normalizeUsage({ input: 5027, output: 239, cacheRead: 4608, cacheWrite: 256 }, "inclusive-input")).toEqual({
			input: 163, output: 239, cacheRead: 4608, cacheWrite: 256, promptTokens: 5027, totalTokens: 5266,
		});
		expect(cacheHitRate({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
		expect(cacheHitPercent({ input: 10, cacheRead: 90, cacheWrite: 0 })).toBe(90);
	});

	it("strictly separates CACHE_TTL_EXPIRED from CACHE_PREFIX_BUST and respects cache warming touches", () => {
		const ttlMs = 300_000; // 5m short retention
		const t0 = 1_700_000_000_000;

		// Case 1: Gap >= 90% of TTL (280s >= 270s) with stable hashes -> TTL expiration ONLY, 0 busts
		const expired = detectCacheAnomalies([
			{ seq: 1, messageCount: 1, toolCount: 13, modelKey: "a/m:medium:short", ttlMs, timestamp: t0, usage: { input: 6, cacheRead: 0, cacheWrite: 10_000 } },
			{ seq: 2, messageCount: 3, toolCount: 13, modelKey: "a/m:medium:short", ttlMs, timestamp: t0 + 280_000, usage: { input: 6, cacheRead: 3_000, cacheWrite: 8_000 } },
		]);
		expect(expired.busts).toHaveLength(0);
		expect(expired.ttlExpirations).toHaveLength(1);
		expect(expired.ttlExpirations[0]).toMatchObject({ seq: 2, prevCached: 10_000, actualRead: 3_000, ttlMs });

		// Case 2: Cache warming touched at t0 + 200s -> gap to t0 + 280s is only 80s (< 270s) -> REAL bust!
		const bustedAfterWarm = detectCacheAnomalies([
			{ seq: 1, messageCount: 1, toolCount: 13, modelKey: "a/m:medium:short", ttlMs, timestamp: t0, usage: { input: 6, cacheRead: 0, cacheWrite: 10_000 } },
			{ seq: 2, isCacheWarm: true, modelKey: "a/m:medium:short", ttlMs, timestamp: t0 + 200_000, usage: { input: 6, cacheRead: 10_000, cacheWrite: 0 } },
			{ seq: 3, messageCount: 3, toolCount: 13, modelKey: "a/m:medium:short", ttlMs, timestamp: t0 + 280_000, usage: { input: 6, cacheRead: 3_000, cacheWrite: 8_000 } },
		]);
		expect(bustedAfterWarm.ttlExpirations).toHaveLength(0);
		expect(bustedAfterWarm.busts).toHaveLength(1);
		expect(bustedAfterWarm.busts[0]).toMatchObject({ seq: 3, prevCached: 10_000, actualRead: 3_000 });

		// Case 3: 1h long retention -> 5m gap is NOT TTL expired, must report real bust
		const longRetention = detectCacheAnomalies([
			{ seq: 1, messageCount: 1, toolCount: 13, modelKey: "a/m:medium:long", ttlMs: 3_600_000, timestamp: t0, usage: { input: 6, cacheRead: 0, cacheWrite: 10_000 } },
			{ seq: 2, messageCount: 3, toolCount: 13, modelKey: "a/m:medium:long", ttlMs: 3_600_000, timestamp: t0 + 300_000, usage: { input: 6, cacheRead: 3_000, cacheWrite: 8_000 } },
		]);
		expect(longRetention.ttlExpirations).toHaveLength(0);
		expect(longRetention.busts).toHaveLength(1);

		// Case 4: Prefix mutation even after TTL -> classified as bust, not benign TTL expiry
		const mutatedAfterTtl = detectCacheAnomalies([
			{ seq: 1, messageCount: 1, toolCount: 13, modelKey: "a/m:medium:short", ttlMs, timestamp: t0, usage: { input: 6, cacheRead: 0, cacheWrite: 10_000 } },
			{ seq: 2, messageCount: 3, toolCount: 13, modelKey: "a/m:medium:short", ttlMs, timestamp: t0 + 310_000, prefixMutated: true, usage: { input: 6, cacheRead: 3_000, cacheWrite: 8_000 } },
		]);
		expect(mutatedAfterTtl.ttlExpirations).toHaveLength(0);
		expect(mutatedAfterTtl.busts).toHaveLength(1);
	});

	it("assumes the shortest TTL for gateway models without prompt-cache metadata", () => {
		const t0 = 1_700_000_000_000;
		// Parent idles ~12 min while subagents run (observed live on a Kimi gateway model with ttlMs undefined)
		const idle = detectCacheAnomalies([
			{ seq: 1, messageCount: 3, toolCount: 13, modelKey: "gw/m:high:short", timestamp: t0, usage: { input: 148, cacheRead: 5_632, cacheWrite: 768 } },
			{ seq: 2, messageCount: 5, toolCount: 13, modelKey: "gw/m:high:short", timestamp: t0 + 717_000, usage: { input: 185, cacheRead: 2_304, cacheWrite: 13_312 } },
		]);
		expect(idle.busts).toHaveLength(0);
		expect(idle.ttlExpirations).toEqual([expect.objectContaining({ seq: 2, ttlMs: 300_000, ttlAssumed: true })]);

		// A short gap is still a real bust when the TTL is unknown
		const quick = detectCacheAnomalies([
			{ seq: 1, messageCount: 3, toolCount: 13, modelKey: "gw/m:high:short", timestamp: t0, usage: { input: 148, cacheRead: 5_632, cacheWrite: 768 } },
			{ seq: 2, messageCount: 5, toolCount: 13, modelKey: "gw/m:high:short", timestamp: t0 + 30_000, usage: { input: 185, cacheRead: 2_304, cacheWrite: 13_312 } },
		]);
		expect(quick.busts).toHaveLength(1);
		expect(quick.ttlExpirations).toHaveLength(0);
	});

	it("ignores expected cache resets on model, thinking, retention, tool-set, or compaction changes", () => {
		const t0 = 1_700_000_000_000;
		const changes = detectCacheAnomalies([
			{ seq: 1, messageCount: 1, toolCount: 13, modelKey: "p/m1:medium:short", timestamp: t0, usage: { input: 6, cacheRead: 0, cacheWrite: 10_000 } },
			// Model/thinking change
			{ seq: 2, messageCount: 3, toolCount: 13, modelKey: "p/m1:high:short", timestamp: t0 + 10_000, usage: { input: 6, cacheRead: 2_000, cacheWrite: 9_000 } },
			// Tool-set change (e.g. entering Plan mode)
			{ seq: 3, messageCount: 5, toolCount: 6, modelKey: "p/m1:high:short", timestamp: t0 + 20_000, usage: { input: 6, cacheRead: 1_000, cacheWrite: 11_000 } },
			// Explicit prefix reset (compaction / fork)
			{ seq: 4, messageCount: 7, toolCount: 6, modelKey: "p/m1:high:short", prefixReset: true, timestamp: t0 + 30_000, usage: { input: 6, cacheRead: 0, cacheWrite: 4_000 } },
		]);
		expect(changes.busts).toHaveLength(0);
		expect(changes.ttlExpirations).toHaveLength(0);
	});
});
