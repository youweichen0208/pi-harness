import type { UiMessage } from "../../server/protocol.js";

/** Custom messages that render their own card, so they need no content blocks. */
const SELF_RENDERING_CUSTOM = new Set(["acp-delegate", "goal-review", "goal-wizard"]);

/** Whether a message with zero content blocks still owns a transcript row.
 *
 * Provider failures land as `content: []` with `stopReason: "error"` and an
 * `errorMessage` — e.g. four failed native retries of a 429
 * AccountQuotaExceeded. A truncated turn can likewise settle as `stopReason:
 * "length"` with no text, where the row itself carries the only explanation.
 * Hiding those leaves the question unanswered with no visible reason. Anything
 * else with no blocks is genuinely empty (an interrupted retry): rendering it
 * would leave a blank meta row and a gap under the previous reply. */
export function keepsEmptyContentRow(message: UiMessage): boolean {
	if (message.content.length > 0) return false;
	if (message.role === "custom") return SELF_RENDERING_CUSTOM.has(message.customType ?? "");
	if (message.role !== "assistant") return false;
	return !!message.errorMessage?.trim() || message.stopReason === "length";
}

/** Fold adjacent, error-only assistant messages for display; keep transcript data intact. */
export function repeatedAssistantErrors(messages: readonly UiMessage[], gapIndices: ReadonlySet<number> = new Set()) {
	const counts = new Map<string, number>();
	const hidden = new Map<string, string>();
	let head: UiMessage | undefined;
	for (const [index, message] of messages.entries()) {
		const errorOnly = message.role === "assistant" && message.origin !== "auto-reminder" && message.origin !== "auto-recovery" &&
			!!message.errorMessage?.trim() &&
			message.content.every(block => block.type === "text" && typeof block.text === "string" && !block.text.trim());
		if (errorOnly && head && !gapIndices.has(index) && message.errorMessage === head.errorMessage) {
			counts.set(head.id, (counts.get(head.id) ?? 1) + 1);
			hidden.set(message.id, head.id);
		} else {
			head = errorOnly ? message : undefined;
		}
	}
	return { counts, hidden };
}
