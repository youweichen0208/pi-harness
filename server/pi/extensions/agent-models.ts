import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type ModelChoice = { provider: string; id: string };
export type Thinking = NonNullable<ExtensionContext["thinkingLevel"]>;
export const thinkingLevels: Thinking[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export const isThinking = (value: unknown): value is Thinking => thinkingLevels.includes(value as Thinking);

const LISTED = 40;

export const modelSpec = (model: ModelChoice) => `${model.provider}/${model.id}`;

function catalogue(available: readonly ModelChoice[], current?: ModelChoice) {
	if (!available.length) return "No models are available.";
	const specs = available.map(modelSpec);
	const first = current ? modelSpec(current) : undefined;
	if (first && specs.includes(first)) specs.splice(0, specs.length, first, ...specs.filter(spec => spec !== first));
	const more = specs.length - LISTED;
	return "Available models: " + specs.slice(0, LISTED).join(", ") + (more > 0 ? ` +${more} more` : "") + ".";
}

/** Resolve a subagent's `provider/id` (or an unambiguous bare id) against the
 * models this session may actually run. Never guesses: an unknown or ambiguous
 * name is an error, so a typo cannot silently bill the wrong model. */
export function resolveModel<T extends ModelChoice>(raw: string, available: readonly T[], current?: ModelChoice): { model: T } | { error: string } {
	const spec = raw.trim();
	if (!spec) return { error: "Model must not be empty. " + catalogue(available, current) };
	const exact = available.filter(model => modelSpec(model) === spec);
	const matches = exact.length ? exact : available.filter(model => model.id === spec);
	if (matches.length === 1) return { model: matches[0] };
	if (matches.length > 1) return { error: `Model "${spec}" is ambiguous; use one of: ${matches.map(modelSpec).join(", ")}.` };
	return { error: `Unknown or unavailable model "${spec}". ${catalogue(available, current)}` };
}
