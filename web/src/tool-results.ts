import type { UiMessage, UiToolCallBlock } from "../../server/protocol.js";

interface Message {
	id: string;
	role: string;
	toolName?: string;
	toolCallId?: string;
	content: readonly { type: string; id?: unknown; name?: unknown }[];
}

export interface ToolMatch<T = UiMessage> {
	call: UiToolCallBlock;
	result: T;
	turn: number;
	callIndex: number;
	resultIndex: number;
}

/** Provider call IDs can be reused by a later assistant message. */
export function toolKey(source: string | undefined, id: string) {
	return "tool:" + (source ?? "") + ":" + id;
}

/** Pair the latest native result with its preceding declaration in this
 * user turn. Parallel calls can finish in any order. An orphan or another
 * tool's result must never become evidence that this call succeeded. */
export function matchToolResults<T extends Message>(messages: readonly T[], start = 0) {
	const pending = new Map<string, { call: UiToolCallBlock; key: string; callIndex: number }>();
	const results = new Map<string, ToolMatch<T>>();
	let turn = -1;
	for (let index = start; index < messages.length; index++) {
		const message = messages[index];
		if (message.role === "user") {
			turn = index;
			pending.clear();
		} else if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type !== "toolCall" || typeof block.id !== "string" || !block.id || typeof block.name !== "string") continue;
				pending.set(block.id, { call: block as UiToolCallBlock, key: toolKey(message.id, block.id), callIndex: index });
			}
		} else if (message.role === "toolResult" && message.toolCallId) {
			const match = pending.get(message.toolCallId);
			if (!match || message.toolName && message.toolName !== match.call.name) continue;
			results.set(match.key, { call: match.call, callIndex: match.callIndex, result: message, resultIndex: index, turn });
		}
	}
	return results;
}

export function toolArguments(text?: string): Record<string, unknown> {
	if (!text) return {};
	try {
		const value = JSON.parse(text);
		if (value && typeof value === "object" && !Array.isArray(value)) return value;
	} catch { /* A live tool call may have incomplete arguments. */ }
	return {};
}
