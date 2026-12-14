import { expect, it } from "vitest";
import { withoutRetiredPlans } from "../../web/src/retired-plan.js";
import type { UiMessage } from "../../server/protocol.js";
it("hides old built-in calls and results while retaining accompanying text", () => {
	const messages: UiMessage[] = [
		{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "p", name: "plan", argumentsText: '{}' }, { type: "text", text: "Finished" }] },
		{ id: "r", role: "toolResult", toolName: "plan", toolCallId: "p", content: [{ type: "text", text: "Plan 33213975-1864-4c1d-88c5-90532f82e3a4, revision 2: completed." }] },
	];
	expect(withoutRetiredPlans(messages)).toEqual([{ ...messages[0], content: [{ type: "text", text: "Finished" }] }]);
	expect(messages[0].content).toHaveLength(2);
});
it("preserves third-party plan output", () => {
	const messages: UiMessage[] = [{ id: "r", role: "toolResult", toolName: "plan", toolCallId: "p", content: [{ type: "text", text: "Third-party result" }] }];
	expect(withoutRetiredPlans(messages)).toBe(messages);
});

it("only removes the historical plan declaration paired with the retired result", () => {
	const messages: UiMessage[] = [
		{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "p", name: "plan" }] },
		{ id: "r", role: "toolResult", toolName: "plan", toolCallId: "p", content: [{ type: "text", text: "Plan 82ef, revision 1: completed." }] },
		{ id: "b", role: "assistant", content: [{ type: "toolCall", id: "p", name: "plan" }] },
		{ id: "next", role: "toolResult", toolName: "plan", toolCallId: "p", content: [{ type: "text", text: "Third-party result" }] },
		{ id: "u", role: "user", content: [{ type: "text", text: "Edit" }] },
		{ id: "c", role: "assistant", content: [{ type: "toolCall", id: "p", name: "edit" }] },
		{ id: "last", role: "toolResult", toolName: "edit", toolCallId: "p", content: [] },
	];
	expect(withoutRetiredPlans(messages)).toEqual(messages.slice(2));
});

it("preserves a sibling with the same provider ID inside a legacy batch", () => {
	const batch: UiMessage = { id: "batch", role: "assistant", content: [
		{ type: "toolCall", id: "shared", name: "read", argumentsText: '{"path":"demo.md"}' },
		{ type: "toolCall", id: "shared", name: "plan" },
		{ type: "text", text: "The note is ready." },
	] };
	const result: UiMessage = { id: "old", role: "toolResult", toolName: "plan", toolCallId: "shared",
		content: [{ type: "text", text: "Plan 82ef, revision 1: completed." }] };
	expect(withoutRetiredPlans([batch, result])).toEqual([{ ...batch, content: [batch.content[0], batch.content[2]] }]);
	expect(batch.content).toHaveLength(3);
});
