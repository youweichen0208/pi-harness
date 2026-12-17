import { expect, it } from "vitest";
import { conversationWait, repeatingGoal } from "../../web/src/waiting-indicator.js";
import type { UiMessage } from "../../server/protocol.js";
const user: UiMessage = { id: "u", role: "user", content: [] };
const tool: UiMessage = { id: "a", role: "assistant", content: [{ type: "toolCall", id: "t", name: "bash", argumentsText: '{"command":"npm test"}' }] };
const result: UiMessage = { id: "r", role: "toolResult", toolCallId: "t", toolName: "bash", content: [] };

it("offers a stop during a chain of goal results, including alternating todo updates", () => {
	const chain = Array.from({ length: 4 }, () => [{ ...result, toolName: "todo" }, { ...result, toolName: "goal" }]).flat();
	expect(repeatingGoal(chain.slice(1, -1))).toBe(false);
	expect(repeatingGoal(chain)).toBe(true);
	for (const next of [user, tool, result, { ...tool, content: [{ type: "text", text: "Done" }] }]) {
		expect(repeatingGoal([...chain, next])).toBe(false);
	}
});

const empty = new Map();
const thinking = (key: string) => ({ key, label: "waitThinking", delay: 300 });
it("shows a background wait only after the parent yields and until it resumes", () => {
	const activity = { pending: true, events: [{ name: "prompt_result", at: 10 }, { name: "subagent_event", at: 11 }] };
	const messages = [user, tool, result];
	expect(conversationWait(messages, empty, undefined, activity)?.label).toBe("ompPending");
	expect(conversationWait(messages, empty, undefined, { pending: true, events: [] })?.label).toBe("ompPending");
	expect(conversationWait([user, tool], empty, undefined, activity)).toBeNull();
	expect(conversationWait(messages, empty, "a", activity)).toEqual(thinking("r"));
	activity.events.push({ name: "agent_start", at: 12 });
	expect(conversationWait(messages, empty, undefined, activity)).toEqual(thinking("r"));
});
// Codex-style (remove-wait-status-live-running): running tools are represented by their
// live streaming row, so tool phases return null; only silent non-tool gaps get Thinking.
it("fills the just-sent gap with a minimal Thinking stage and ignores old turns", () => {
	expect(conversationWait([user], empty)).toEqual(thinking("u"));
	expect(conversationWait([tool, result, user], empty)).toEqual(thinking("u"));
	expect(conversationWait([], empty)).toBeNull();
});
it("keeps a Thinking stage after visible text while native lifecycle still runs", () => {
	for (const content of [
		[{ type: "text", text: "Now I will update the domain model." }],
		[{ type: "text", text: "Next step" }, { type: "thinking", thinking: "" }],
		[{ type: "text", text: "", truncated: true }],
	]) {
		expect(conversationWait([user, tool, result, { id: "next", role: "assistant", content }], empty)).toEqual(thinking("next"));
	}
});
it("visible thinking retains its own indicator, empty thinking gets a Thinking stage", () => {
	expect(conversationWait([user, { id: "next", role: "assistant", content: [{ type: "thinking", thinking: "Reasoning" }] }], empty)).toBeNull();
	expect(conversationWait([user, { id: "next", role: "assistant", content: [{ type: "thinking", thinking: "" }] }], empty)).toEqual(thinking("next"));
});
it("shows Thinking in the silent gap after the tool returns", () => {
	expect(conversationWait([user, tool], empty)).toBeNull();
	expect(conversationWait([user, tool], new Map([["t", {}]]))).toBeNull();
	expect(conversationWait([user, tool, result], empty)).toEqual(thinking("r"));
	expect(conversationWait([user, tool, { ...result, toolName: "read" }], empty)).toEqual(thinking("r"));
});
it("reserves Diagnosing for a failed check until the next live action", () => {
	const failed = { ...result, isError: true };
	expect(conversationWait([user, tool, failed], empty)).toEqual({ key: "r", label: "waitDiagnosing", delay: 300 });
	expect(conversationWait([user, { ...failed, toolName: "ask" }], empty)).toEqual(thinking("r"));
	expect(conversationWait([user, failed, tool], empty)).toBeNull();
});
it("does not revive long test/build commands as waiting labels", () => {
	for (const command of ['echo "npm test"', 'echo "example; npm test"', 'cat build.ts', 'sed -n "1,4p" tests.ts', "npm run build"]) {
		expect(conversationWait([user, { ...tool, content: [{ type: "toolCall", id: "t", name: "bash", argumentsText: JSON.stringify({ command }) }] }], empty)).toBeNull();
	}
});
it("defers SSH commands and file reads to their live rows too", () => {
	const command = { ...tool, content: [{ type: "toolCall", id: "t", name: "remote_command", argumentsText: '{"command":"npm test"}' }] };
	expect(conversationWait([user, command], empty)).toBeNull();
	expect(conversationWait([user, { ...result, toolName: "remote_read" }], empty)).toEqual(thinking("r"));
});

it("lets live, summary-only and restricted thinking own their progress cue", () => {
	const thought = (data: Record<string, unknown>): UiMessage => ({ id: "t", role: "assistant", content: [{ type: "thinking", thinking: "", ...data }] });
	for (const data of [{}, { redacted: true }, { displaySummary: "Planning" }]) {
		expect(conversationWait([user, thought(data)], empty, "t")).toBeNull();
	}
	expect(conversationWait([user, thought({ redacted: true })], empty)).toBeNull();
	expect(conversationWait([user, thought({ displaySummary: "Planning" })], empty)).toBeNull();
	expect(conversationWait([user, thought({ thinking: "internal", displaySummary: "" })], empty)).toEqual(thinking("t"));
});
