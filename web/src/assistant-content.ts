import { unexecutedInReply } from "./tool-text.js";
import { splitLeakedThinking } from "./leaked-thinking.js";
import type { UiMessage } from "../../server/protocol.js";

type Thought = { type: string; thinking?: unknown; displaySummary?: unknown; redacted?: unknown };

/** All readers, including search and child transcripts, use the same
 * displayable content. An explicitly empty summary takes precedence. */
export function thinkingText(block: Thought) {
	if (block.type !== "thinking" || block.redacted) return "";
	const text = block.displaySummary ?? block.thinking;
	return typeof text === "string" ? text : "";
}

export function hasThought(block: Thought) {
	return block.type === "thinking" && (block.redacted === true || !!thinkingText(block).trim());
}

/** Tag-only fragments create neither a blank row nor a boundary in a chain of calls. */
export function hasAssistantText(text: unknown) {
	if (typeof text !== "string" || !text.trim()) return false;
	const parts = splitLeakedThinking(text);
	return !parts || !!parts.visible || !!parts.leaked;
}

/** An empty retry contributes no row. A truncation or a provider error
 * still has an explanation even when there are no text blocks. */
export function isEmptyReply(message: UiMessage): boolean {
	return message.role === "assistant" && message.stopReason !== "length" && !message.errorMessage && !message.content.some(block =>
		block.type === "text" ? block.truncated || hasAssistantText(block.text)
			: block.type === "thinking" ? hasThought(block) : true);
}

/** Copy what the assistant said, excluding the process and folded provider tags. */
export function replyText(message: UiMessage): string {
	const failed = unexecutedInReply(message);
	return message.content.flatMap((block, index) => {
		if (block.type !== "text" || typeof block.text !== "string") return [];
		const source = failed && index === message.content.length - 1 ? failed.before : block.text;
		const text = splitLeakedThinking(source)?.visible ?? source;
		return text.trim() ? [text] : [];
	}).join("\n");
}
