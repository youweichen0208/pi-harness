import { describe, expect, it } from "vitest";
import { projectMessage } from "../../server/omp/presentation.js";
import { activityEvent, initialActivity } from "../../server/omp/activity.js";
import { chatToolState } from "../../web/src/chat-tool-state.js";
import { turnChanges } from "../../web/src/changes.js";
import { applyMessageDelta } from "../../web/src/message-delta.js";
import type { UiMessage } from "../../server/protocol.js";

function transcript(...tools: [string, object, object?, boolean?][]) {
	const messages: UiMessage[] = [{ id: "user", role: "user", content: [] }];
	tools.forEach(([toolName, details, args = {}, isError = false], index) => {
		const toolCallId = "t" + index;
		messages.push(projectMessage({ role: "assistant", content: [{ type: "toolCall", name: toolName, id: toolCallId, arguments: args }] }, messages.length)!);
		messages.push(projectMessage({ role: "toolResult", toolCallId, toolName, details, content: [], isError }, messages.length)!);
	});
	return messages;
}

describe("native turn evidence", () => {
	it("uses native durations, suppresses private fields and promotes late narration without duplicate text", () => {
		const message = projectMessage({ role: "assistant", timestamp: 1000, completedAt: 2010, duration: 1000, content: [
			{ type: "thinking", duration: 120, thinking: "Audit", thinkingSignature: "private" },
			{ type: "thinking", duration: 50, thinking: "Hello", narration: true },
			{ type: "redactedThinking", data: "private" },
			{ type: "anthropicServerTool", block: { name: "search", encrypted_content: "private", input: { query: "Hello", token: "private" } } },
			{ type: "toolCall", id: "a", name: "extension", arguments: { path: "ok", apiKey: "private", nested: { headers: { cookie: "private" } } } },
		] }, 1)!;
		expect(message).toMatchObject({ completedAt: 2010, durationMs: 1000 });
		expect(message.content[0]).toMatchObject({ durationMs: 120, displaySummary: "Audit" });
		expect(message.content[1]).toEqual({ type: "text", text: "Hello" });
		expect(message.content[2]).toMatchObject({ redacted: true });
		expect(JSON.stringify(message)).not.toContain("private");
		const before = { stats: { tokens: {} }, streamingMessage: { id: "a", content: [{ type: "thinking", thinking: "Hello" }, { type: "text", text: "world" }] } };
		const next = applyMessageDelta(before, { type: "message_delta", messageId: "a", conversationId: "c", seq: 1, usage: null,
			assistantMessageEvent: { type: "text_end", contentIndex: 0, finalBlock: { type: "text", text: "Hello" } } });
		expect(next.streamingMessage.content).toEqual([{ type: "text", text: "Hello" }, { type: "text", text: "world" }]);
	});
	it("ignores staged, rejected, uncommitted, message and process writes", () => {
		const ast = { applied: false, files: ["pending.js"] };
		const messages = transcript(["ast_edit", ast], ["reject", { action: "discard", sourceResultDetails: ast }],
			["write", { touchesNoFiles: true }, { path: "notes" }], ["write", { proc: { input: "private" } }, { path: "proc://run/stdin" }],
			["write", { message: {} }, { path: "message://child" }], ["todo", { uncommitted: "stale", phases: [] }]);
		expect(turnChanges(messages, "/project")).toEqual([]);
		expect(messages[2].details).toEqual({ proposal: "pending" });
		expect(messages[4].details).toEqual({ proposal: "discarded" });
		expect(messages[6].details).toEqual({ touchesNoFiles: true });
		expect(messages.at(-1)?.todos).toBeUndefined();
		expect(JSON.stringify(messages)).not.toContain("private");
	});
	it("retains successful paths, moves, deletes and writes without manufacturing totals", () => {
		const messages = transcript(["apply_patch", { perFileResults: [
			{ path: "/project/a.ts", sourcePath: "/project/old.ts", diff: "-1 old\n+1 new", oldText: "private" },
			{ path: "gone.ts", op: "delete", diff: "-1 remove" }, { path: "failed.ts", isError: true, errorText: "failed" },
		] }, {}, true], ["write", { resolvedPath: "/project/a.ts" }, { path: "other", content: "two\nlines" }],
		["resolve", { action: "apply", sourceToolName: "ast_edit", sourceResultDetails: { applied: true, files: ["b.js"], fileReplacements: [{ path: "b.js", count: 3 }] } }]);
		expect(turnChanges(messages, "/project")).toMatchObject([
			{ path: "a.ts", oldPath: "old.ts", op: "move", counted: false, toolIds: ["t0", "t1"] },
			{ path: "gone.ts", op: "delete", counted: true, removed: 1 },
			{ path: "b.js", counted: false, toolIds: ["t2"] },
		]);
		expect(JSON.stringify(messages)).not.toContain("private");
	});
	it("keeps a complete path on a large write without attributing its preview to the diff", () => {
		const messages = transcript(["write", {}, { content: 'text "\\n"\n'.repeat(8000), apiKey: "private", path: "src/long.ts" }]);
		const block = messages[1].content[0];
		if (block.type !== "toolCall" || typeof block.argumentsText !== "string") throw Error("expected arguments");
		expect(block.argumentsTruncated).toBe(true);
		expect(block.argumentsText.length).toBeLessThanOrEqual(20_000);
		expect(JSON.parse(block.argumentsText)).toMatchObject({ path: "src/long.ts", content: expect.stringContaining("text") });
		expect(block.argumentsText).not.toContain("private");
		expect(turnChanges(messages, "/repo")).toMatchObject([{ path: "src/long.ts", counted: false, lines: [] }]);
	});
	it("counts native numbered lines and keeps rejected or unchanged files out of Review", () => {
		const messages = transcript(["edit", { perFileResults: [
			{ path: "/var/tmp/project/a.ts", op: "update", oldText: "a", newText: "b", diff: " 1|head\n-2|a\n+2|b\n 3|tail", firstChangedLine: 2 },
			{ path: "b.ts", op: "update", oldText: "private", newText: "private", diff: "" },
			{ path: "c.ts", op: "update", diff: "" },
		] }], ["write", {}, { path: "proc://shell/stdin", content: "no file" }], ["edit", { cancelled: true }, { path: "x" }]);
		expect(JSON.stringify(messages)).not.toContain("private");
		expect(chatToolState({ streaming: false, result: messages[2] })).toBe("partial");
		expect(turnChanges(messages, "/private/var/tmp/project")).toMatchObject([
			{ path: "a.ts", added: 1, removed: 1, counted: true, firstChangedLine: 2, lines: [
				{ marker: " ", text: "head" }, { marker: "-", oldLine: 2, text: "a" },
				{ marker: "+", newLine: 2, text: "b" }, { marker: " ", text: "tail" },
			] },
		]);
	});
	it("projects only executed structured changes even within a failed parent command", () => {
		const edit = { tool: "edit", mode: "execute", exitCode: 0, inner: { path: "real", diff: "+1 ok" } };
		const messages = transcript(["bash", { changes: [edit, { ...edit, exitCode: 1 }, { ...edit, mode: "help" },
			{ tool: "write", mode: "execute", exitCode: 0, args: { content: "made\n" }, inner: { resolvedPath: "new" } },
			{ ...edit, inner: { path: "huge", diff: "+1 ok\n… (truncated)" } },
		], changesOmitted: 2, wallTimeMs: 55, exitCode: 1 }, { command: "echo example" }, true]);
		expect(messages[2].durationMs).toBe(55);
		expect(messages[2].details).toMatchObject({ omitted: 2, exitCode: 1 });
		expect(turnChanges(messages, "/project")).toMatchObject([{ path: "real", added: 1 }, { path: "new", op: "create", added: 1 }, { path: "huge", counted: false, truncated: true }]);
	});
	it("keeps historical Todos and associates parent, child and background terminal events by id", () => {
		const messages = transcript(["todo", { phases: [{ name: "Step", tasks: [{ content: "Check", status: "completed", notes: ["private"] }] }] }],
			["task", { results: [{ id: "child", agent: "worker", task: "work", exitCode: 0, output: "private" }] }],
			["eval", { async: { state: "running", jobId: "job", type: "eval" } }]);
		expect(messages[2].todos).toEqual([{ phase: "Step", text: "Check", status: "completed" }]);
		expect(messages[4].agents).toMatchObject([{ parentToolCallId: "t1", id: "child", status: "completed" }]);
		expect(messages[6].jobs).toMatchObject([{ status: "running", id: "job" }]);
		const result = projectMessage({ role: "custom", customType: "async-result", display: true, details: { jobs: [{ jobId: "job", status: "cancelled", durationMs: 121, schema: "private" }] } }, 0);
		expect(result?.jobs).toMatchObject([{ status: "cancelled", id: "job", durationMs: 121 }]);
		const activity = initialActivity();
		activityEvent(activity, "subagent_lifecycle", { payload: { id: "child", agent: "worker", parentToolCallId: "t1", status: "started" } });
		activityEvent(activity, "subagent_progress", { payload: { progress: { id: "child", status: "running" } } });
		expect(activity.agents).toMatchObject([{ parentToolCallId: "t1", id: "child", name: "worker", status: "running" }]);
		expect(JSON.stringify([messages, result])).not.toContain("private");
	});
});

it("unwraps only native async delivery notices and retains previews, errors and literal output", () => {
	const custom = (content: string, type = "task") => projectMessage({
		role: "custom", customType: "async-result", display: true, content,
		details: { jobs: [{ jobId: "Scout", type, status: "failed", schema: "private" }] },
	}, 4)!;
	const text = '<task-result id="Scout" status="failed">\n<error>Conflict</error>\n<preview full-output="agent://Scout">\nline one\nline two\n</preview>\n</task-result>';
	const notice = "<system-notice>\nBackground job Scout has completed.\nResume your work using the result below.\n" + text + "\n\nScout was aborted — transcript at history://Scout\n</system-notice>";
	expect(custom(notice).content[0]).toEqual({ type: "text", text: "Conflict\n\nline one\nline two", truncated: true });
	expect(custom(text).content[0]).toEqual({ type: "text", text });
	expect(custom(notice, "bash").content[0]).toMatchObject({ text: expect.stringContaining(text) });
});
