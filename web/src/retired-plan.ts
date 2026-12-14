import { matchToolResults } from "./tool-results.js";
import type { UiContentBlock, UiMessage } from "../../server/protocol.js";

/** Hide retired built-in results, without suppressing third-party tools named plan. */
export function withoutRetiredPlans(messages: UiMessage[]): UiMessage[] {
	const retired = new Set(messages.filter(message => message.role === "toolResult" && message.toolName === "plan" &&
		message.content.some(block => block.type === "text" && typeof block.text === "string" &&
			/^Plan [\da-f-]+, revision \d+: (?:active|completed|cancelled|failed)\.$/i.test(block.text.trim()))));
	if (!retired.size) return messages;
	// Even siblings in one legacy message can share a provider call ID.
	const hidden = new Set<UiContentBlock>();
	for (const { call, result } of matchToolResults(messages).values()) if (retired.has(result)) hidden.add(call);
	return messages.flatMap(message => {
		if (retired.has(message)) return [];
		if (message.role !== "assistant") return [message];
		const content = message.content.filter(block => !hidden.has(block));
		return content.length === message.content.length ? [message] : content.length || message.errorMessage ? [{ ...message, content }] : [];
	});
}
