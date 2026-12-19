import { describe, expect, it } from "vitest";
import { initialActivity } from "../../server/pi/chat.js";
import type { PiTodo, UiMessage, UiState } from "../../server/protocol.js";
import { startsTaskList } from "../../web/src/task-list.js";

const step = (text: string, status: PiTodo["status"] = "pending"): PiTodo => ({ phase: "Plan", text, status });
const plan = [step("Inspect", "in_progress"), step("Verify")];
const result = (todos: PiTodo[]): UiMessage => ({ id: "todo", role: "toolResult", toolName: "todo", content: [], todos });
function snapshot(todos: PiTodo[], { ready = true, streaming = true, pending = false, messages = [] as UiMessage[] } = {}) {
	return {
		conversationId: "chat", sessionId: "session", isStreaming: streaming, messages,
		runtime: { ready, version: "fixture", profile: "chat" }, activity: { ...initialActivity(), todos, pending },
	} as UiState;
}

describe("revealing the task list", () => {
	it("requires a live checklist with unfinished steps", () => {
		const empty = snapshot([]);
		expect(startsTaskList(empty, snapshot([]))).toBe(false);
		expect(startsTaskList(empty, snapshot([step("Old", "completed")]))).toBe(false);
		expect(startsTaskList(empty, snapshot(plan, { streaming: false }))).toBe(false);
		expect(startsTaskList(empty, snapshot(plan))).toBe(true);
		expect(startsTaskList(empty, snapshot(plan, { streaming: false, pending: true }))).toBe(true);
	});

	it("accepts a checklist delivered with settlement, but not restored results", () => {
		const settled = snapshot(plan, { streaming: false, messages: [result(plan)] });
		expect(startsTaskList(snapshot([]), settled)).toBe(true);
		expect(startsTaskList(snapshot([], { ready: false }), settled)).toBe(false);
		expect(startsTaskList(snapshot([]), snapshot(plan, { ready: false }))).toBe(false);
		expect(startsTaskList(snapshot([]), { ...settled, sessionId: "other" })).toBe(false);
		expect(startsTaskList(snapshot([]), { ...settled, conversationId: "other" })).toBe(false);
		expect(startsTaskList(snapshot([], { messages: settled.messages }), settled)).toBe(false);
	});

	it("respects dismissal through edits, status updates, reordering and additions", () => {
		const shown = snapshot(plan);
		for (const next of [
			[...plan].reverse(),
			[step("Inspect", "completed"), step("Verify", "in_progress")],
			[...plan, step("Report")],
		]) expect(startsTaskList(shown, snapshot(next, { messages: [result(next)] }))).toBe(false);
		expect(startsTaskList(shown, snapshot([step("Updated")]))).toBe(false);
		expect(startsTaskList(snapshot([step("Verify", "completed")]), snapshot([step("Verify")]))).toBe(false);
	});

	it("can reveal a new plan after clearing, completing or replacing the previous list", () => {
		const replacement = [step("Review")];
		expect(startsTaskList(snapshot(plan), snapshot([]))).toBe(false);
		expect(startsTaskList(snapshot([]), snapshot(plan))).toBe(true);
		expect(startsTaskList(snapshot([step("Verify", "completed")]), snapshot(replacement))).toBe(true);
		expect(startsTaskList(snapshot(plan), snapshot(replacement, { messages: [result(replacement)] }))).toBe(true);
	});
});
