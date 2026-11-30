import { expect, test } from "vitest";
import type { UiMessage } from "../../server/protocol.js";
import { keepsEmptyContentRow, repeatedAssistantErrors } from "../../web/src/assistant-error-presentation.js";

const error = (id: string, errorMessage = "Request timed out.", content: UiMessage["content"] = []): UiMessage =>
	({ id, role: "assistant", content, errorMessage });

test("adjacent identical error-only replies share one visible message", () => {
	const messages = [error("a"), error("b"), error("c"), error("d")];
	const { counts, hidden } = repeatedAssistantErrors(messages);
	expect([...counts]).toEqual([["a", 4]]);
	expect([...hidden]).toEqual([["b", "a"], ["c", "a"], ["d", "a"]]);
	expect(messages).toHaveLength(4);
});

test("a content-less provider failure keeps its row", () => {
	// Real shape recorded in a Kimi 5-hour-quota exhaustion: the SDK stores four
	// failed native retries as `content: []` with stopReason "error".
	const quota = error("quota", "429 Provider returned error: AccountQuotaExceeded");
	expect(keepsEmptyContentRow(quota)).toBe(true);
	expect(keepsEmptyContentRow({ ...quota, errorMessage: "   " })).toBe(false);
	// A truncated turn with no text still owns the row that explains it.
	expect(keepsEmptyContentRow({ id: "limited", role: "assistant", content: [], stopReason: "length" })).toBe(true);
	// Genuinely empty replies and non-assistant rows stay hidden.
	expect(keepsEmptyContentRow({ id: "blank", role: "assistant", content: [], stopReason: "stop" })).toBe(false);
	expect(keepsEmptyContentRow({ id: "u", role: "user", content: [] })).toBe(false);
	expect(keepsEmptyContentRow(error("text", "boom", [{ type: "text", text: "partial" }]))).toBe(false);
	expect(keepsEmptyContentRow({ id: "card", role: "custom", customType: "acp-delegate", content: [] })).toBe(true);
});

test("other content, different errors, and turn boundaries stop the fold", () => {
	const messages: UiMessage[] = [
		error("a"),
		error("b", "Other error"),
		error("c", "Other error", [{ type: "text", text: "Partial answer" }]),
		error("d"),
		{ id: "u", role: "user", content: [{ type: "text", text: "again" }] },
		error("e"),
		error("f"),
	];
	const { counts, hidden } = repeatedAssistantErrors(messages, new Set([6]));
	expect(counts.size).toBe(0);
	expect(hidden.size).toBe(0);
});
