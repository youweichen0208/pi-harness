import type { SettingsManager } from "@earendil-works/pi-coding-agent";

/** Leave room for new input/tool output before the 100k acceptance target.
 * Native settings remain authoritative; no configuration is written. */
export const DEFAULT_COMPACTION_TRIGGER = 40_000;
export const DEFAULT_RECENT_TOKENS = 4_000;
export const DEFAULT_CONTEXT_LIMIT = 100_000;

export function contextLimit(env: NodeJS.ProcessEnv = process.env): number | undefined {
	if (env.PI_WEB_CONTEXT_LIMIT === "0") return undefined;
	const value = Number(env.PI_WEB_CONTEXT_LIMIT);
	return Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_CONTEXT_LIMIT;
}

/** Admission uses the SDK's full provider-context estimate, including prompt/tools.
 * It never drops messages, pretends to know the provider tokenizer, or retries. */
export function enforceContextLimit(tokens: number, env: NodeJS.ProcessEnv = process.env): void {
	const limit = contextLimit(env);
	if (limit !== undefined && tokens > limit) {
		throw new Error(`Context input estimate ${tokens} exceeds the pi-harness limit ${limit}; request was not sent. Reduce the input or use a new conversation with file references. For an existing oversized history, explicitly raise PI_WEB_CONTEXT_LIMIT for migration/compaction. No messages were discarded.`);
	}
}

export function withContextPolicy(settings: SettingsManager): SettingsManager {
	const reserve = settings.getCompactionReserveTokens.bind(settings);
	const recent = settings.getCompactionKeepRecentTokens.bind(settings);
	type Selection = Parameters<SettingsManager["getCompactionSettings"]>[0];
	const explicit = (model: Selection, field: "reserveTokens" | "keepRecentTokens") => {
		const config = settings.getSettings().compaction;
		return (model && config?.modelOverrides?.[`${model.provider}/${model.id}`]?.[field]) !== undefined || config?.[field] !== undefined;
	};
	settings.getCompactionReserveTokens = model => {
		const native = reserve(model); // Preserve native validation, including malformed overrides.
		const limit = contextLimit();
		if (limit === undefined || explicit(model, "reserveTokens")) return native;
		const trigger = Math.min(DEFAULT_COMPACTION_TRIGGER, Math.max(1, Math.floor(limit * 0.4)));
		const window = model && "contextWindow" in model ? model.contextWindow : undefined;
		return typeof window === "number" && Number.isSafeInteger(window) && window > 0
			? Math.max(native, window - trigger) : native;
	};
	settings.getCompactionKeepRecentTokens = model => {
		const native = recent(model);
		const limit = contextLimit();
		return limit === undefined || explicit(model, "keepRecentTokens") ? native : Math.min(native, DEFAULT_RECENT_TOKENS, Math.floor(limit * 0.04));
	};
	return settings;
}
