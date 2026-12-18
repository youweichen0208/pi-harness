import { hasThought } from "./assistant-content.js";
import type { PiActivity, UiMessage, UiToolCallBlock } from "../../server/protocol.js";

export function activeTurnTool(messages: readonly UiMessage[], completed: ReadonlyMap<string, unknown>): UiToolCallBlock | undefined {
	const results = new Set<string>();
	// Only the current user turn can be working; old interrupted tool calls stay old.
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === "user") break;
		if (message.role === "toolResult" && message.toolCallId) results.add(message.toolCallId);
		if (message.role !== "assistant") continue;
		for (const block of [...message.content].reverse()) {
			if (block.type === "toolCall" && typeof block.id === "string" && typeof block.name === "string" && !results.has(block.id) && !completed.has(block.id)) return block as UiToolCallBlock;
		}
		// A later assistant tool batch supersedes missing results from an older attempt.
		if (message.content.some(block => block.type === "toolCall")) return undefined;
	}
}

export type WaitLabel = "waitThinking" | "waitDiagnosing" | "piPending";
export interface WaitStage { key: string; label: WaitLabel; delay: number }

/** A live tool or thought owns its progress indicator. Only fill the
 * quiet gaps while Pi still marks the session as unsettled. */
export function conversationWait(messages: readonly UiMessage[], completed: ReadonlyMap<string, unknown>, liveId?: string,
	activity?: Pick<PiActivity, "pending" | "events">): WaitStage | null {
	const userIndex = messages.findLastIndex(m => m.role === "user");
	const turn = messages.slice(userIndex + 1);
	// A running tool owns the running state through its live row.
	if (activeTurnTool(turn, completed)) return null;
	// A yielded prompt remains unsettled until the job wakes the parent.
	// A subsequent agent_start takes precedence even before get_state catches up.
	if (!liveId && activity?.pending) {
		const parent = activity.events.findLast(e => e.name === "agent_start" || e.name === "agent_end" || e.name === "prompt_result");
		if (parent?.name !== "agent_start") return { key: messages[userIndex]?.id ?? "pending", label: "piPending", delay: 300 };
	}
	const thinking = (key: string): WaitStage => ({ key, label: "waitThinking", delay: 300 });
	for (let i = turn.length - 1; i >= 0; i--) {
		const message = turn[i];
		if (message.role === "toolResult") {
			// Only label a diagnostic gap when a command or code check actually
			// failed. A slow command, cancelled form or ordinary tool is not one.
			if (message.isError && ["bash", "bash_task", "python", "lsp", "diagnostics"].includes(message.toolName ?? "")) {
				return { key: message.id, label: "waitDiagnosing", delay: 300 };
			}
			return thinking(message.id);
		}
		if (message.role !== "assistant") continue;
		for (const block of [...message.content].reverse()) {
			if (block.type === "toolCall" && typeof block.id === "string") return null;
			if (block.type === "text" && ((typeof block.text === "string" && block.text.trim()) || block.truncated)) return thinking(message.id);
			if (block.type === "thinking") {
				if (message.id === liveId || hasThought(block)) return null;
				if (message.content.some(b => b.type === "text" && (typeof b.text === "string" && b.text.trim() || b.truncated))) return thinking(message.id);
				if (message.content.some(hasThought)) return null;
				return thinking(message.id);
			}
		}
	}
	const user = messages[userIndex];
	return user ? thinking(user.id) : null;
}
