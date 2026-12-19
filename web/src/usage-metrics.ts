import {
	cacheHitPercent as sharedCacheHitPercent,
	detectUsageSemantics,
	normalizeUsage,
	type TokenUsageLike,
	type UsageSemantics,
} from "../../server/pi/usage-semantics.js";

export interface TokenUsage { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface UsageMessage { role: string; usage?: TokenUsage; timestamp?: number }

/** Cache read divided by all prompt input reported by the model. */
export function cacheHitPercent(usage: Pick<TokenUsage, "input" | "cacheRead" | "cacheWrite">, semantics: UsageSemantics = "standard"): number | null {
	return sharedCacheHitPercent(usage, semantics);
}

export function recentModelUsages(messages: readonly UsageMessage[], limit = 12): TokenUsage[] {
	return messages.filter((message) => message.role === "assistant" && message.usage &&
		message.usage.input + message.usage.cacheRead + message.usage.cacheWrite > 0)
		.slice(-limit).map((message) => message.usage!);
}

/**
 * Compute session cache hit percentage using the same inclusive-input normalization
 * as Request Monitor when per-message usages are available, keeping UsagePopover and
 * Request Monitor strictly aligned on proxies that include cached tokens in `input`.
 */
export function sessionCacheHitSummary(
	messages: readonly UsageMessage[] | undefined,
	fallbackTotals?: Pick<TokenUsage, "input" | "cacheRead" | "cacheWrite">,
): { percent: number | null; semantics: UsageSemantics } {
	const samples = (messages ?? [])
		.filter((m): m is UsageMessage & { usage: TokenUsage } => m.role === "assistant" && !!m.usage)
		.map(m => ({ usage: m.usage as TokenUsageLike }));
	const semantics = detectUsageSemantics(samples);
	if (semantics === "inclusive-input" && samples.length > 0) {
		let prompt = 0, read = 0;
		for (const sample of samples) {
			const norm = normalizeUsage(sample.usage, semantics);
			prompt += norm.promptTokens;
			read += norm.cacheRead;
		}
		return { percent: prompt > 0 ? Math.round(read / prompt * 100) : null, semantics };
	}
	if (fallbackTotals) {
		return { percent: sharedCacheHitPercent(fallbackTotals, "standard"), semantics: "standard" };
	}
	if (samples.length > 0) {
		let prompt = 0, read = 0;
		for (const sample of samples) {
			const norm = normalizeUsage(sample.usage, "standard");
			prompt += norm.promptTokens;
			read += norm.cacheRead;
		}
		return { percent: prompt > 0 ? Math.round(read / prompt * 100) : null, semantics: "standard" };
	}
	return { percent: null, semantics: "standard" };
}

/** Usage alone cannot identify a provider's cache invalidation cause. */
export function cacheObservation(usage: TokenUsage, semantics: UsageSemantics = "standard"): "new-write" | "fresh-input" | "no-read" | "unknown" {
	const norm = normalizeUsage(usage, semantics);
	const total = norm.promptTokens;
	if (total === 0) return "unknown";
	if (norm.cacheWrite > 0 && norm.cacheWrite / total >= 0.25) return "new-write";
	if (norm.input / total >= 0.5) return "fresh-input";
	if (norm.cacheRead === 0) return "no-read";
	return "unknown";
}
