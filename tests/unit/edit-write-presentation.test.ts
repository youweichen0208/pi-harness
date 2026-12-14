import { expect, test } from "vitest";
import type { UiMessage, UiToolCallBlock } from "../../server/protocol.js";
import { turnChanges } from "../../web/src/changes.js";
import { toolFiles } from "../../web/src/tool-presentation.js";
import { matchToolResults } from "../../web/src/tool-results.js";
import { clampDiffPreview, EDIT_WRITE_PREVIEW_LINES, editWriteChange, parseEditDiff, retriedEditIds, type ChangeLine } from "../../web/src/edit-write-presentation.js";

const call = (id: string, name: string, args: object): UiToolCallBlock => ({ type: "toolCall", id, name, argumentsText: JSON.stringify(args) });
const result = (id: string, details?: object, isError = false): UiMessage => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, isError, content: [{ type: "text", text: isError ? "Could not find exact text in file" : "Successfully replaced text" }], details });

test("edit diff has two line number columns and separate nearby changes", () => {
	const diff = " 18     def upgrade():\n 19         before()\n-20         nullable=True\n+20         nullable=False\n 21         after()\n   ...\n 41 def clean_db():\n-42     delete()\n+42     truncate()\n+43     commit()\n 43 done()";
	const { hunks, truncated } = parseEditDiff(diff);
	expect(truncated).toBe(false);
	expect(hunks).toHaveLength(2);
	expect(hunks[0]).toMatchObject({ line: 20, functionName: "def upgrade():" });
	expect(hunks[0].lines.map(({ marker, oldLine, newLine }) => [marker, oldLine, newLine])).toEqual([[" ", 18, 18], [" ", 19, 19], ["-", 20, undefined], ["+", undefined, 20], [" ", 21, 21]]);
	const change = editWriteChange(call("e1", "edit", { path: "migrations/a.py", oldText: "a", newText: "b" }), result("e1", { diff, firstChangedLine: 20 }));
	expect(change).toMatchObject({ path: "migrations/a.py", added: 3, removed: 2, firstChangedLine: 20 });
});

test("multiple edits in one SDK diff segment become separate hunks", () => {
	const diff = " 10 def first():\n-11     old()\n+11     new()\n 12     a()\n 13     b()\n 14     c()\n 15     d()\n 16     e()\n 17 def second():\n-18     before()\n+18     after()\n 19     done()";
	const { hunks, truncated } = parseEditDiff(diff);
	expect(truncated).toBe(false);
	expect(hunks).toHaveLength(2);
	expect(hunks.map((hunk) => hunk.line)).toEqual([11, 18]);
	expect(hunks.map((hunk) => hunk.functionName)).toEqual(["def first():", "def second():"]);
	expect(hunks[0].lines.at(-1)?.oldLine).toBe(13);
	expect(hunks[1].lines[0].oldLine).toBe(16);
});

test("write counts actual lines and failed edits preserve sought text", () => {
	expect(editWriteChange(call("w1", "write", { path: "api/main.py", content: "one\ntwo\n" }), result("w1"))).toMatchObject({ added: 2, removed: 0, empty: false });
	expect(editWriteChange(call("w2", "write", { path: "api/__init__.py", content: "" }), result("w2"))).toMatchObject({ added: 0, empty: true });
	const failed = editWriteChange(call("e1", "edit", { path: "api/main.py", oldText: "def enqueue():\n  pass", newText: "def enqueue():\n  return 1" }), result("e1", undefined, true));
	expect(failed).toMatchObject({ error: true, added: 0, removed: 0 });
	expect(failed?.hunks[0].lines.map((line) => line.text)).toEqual(["def enqueue():", "  pass"]);
});

test("successful edit without SDK diff still shows the applied replacement", () => {
	const change = editWriteChange(call("e-fallback", "edit", { path: "ledger/monthly.py", oldText: "month = digest[\"month\"]", newText: "month = state.month" }), result("e-fallback"));
	expect(change).toMatchObject({ kind: "edit", added: 1, removed: 1, empty: false });
	expect(change?.hunks[0].lines.map((line) => [line.marker, line.text])).toEqual([["-", "month = digest[\"month\"]"], ["+", "month = state.month"]]);
});

test("replacement fallback excludes unchanged surrounding lines from counts", () => {
	const change = editWriteChange(call("e-context", "edit", { path: "a.py", oldText: "before\nold\nafter", newText: "before\nnew\nafter" }), result("e-context"));
	expect(change).toMatchObject({ added: 1, removed: 1, fromArguments: true });
	expect(change?.hunks[0].lines.map((line) => line.marker)).toEqual([" ", "-", "+", " "]);
});

test("issue #66: a live edit without a result previews its streamed arguments", () => {
	const change = editWriteChange(call("e-live", "edit", { path: "api/main.py", oldText: "old", newText: "new" }));
	expect(change).toMatchObject({ added: 1, removed: 1, empty: false, fromArguments: true });
	expect(change?.hunks[0].lines.map((line) => [line.marker, line.text])).toEqual([["-", "old"], ["+", "new"]]);
});

test("issue #66: an edit whose arguments never streamed stays empty, not a fake diff", () => {
	expect(editWriteChange(call("e-trunc", "edit", {}))).toMatchObject({ path: "", empty: true, fromArguments: false });
	const streamed = { ...call("e-half", "edit", {}), argumentsText: '{"path":"api/main.py","oldText":"ol' } as UiToolCallBlock;
	expect(editWriteChange(streamed)).toMatchObject({ path: "", empty: true, fromArguments: false });
});

test("a later successful edit of the same path marks only the earlier failure as retried", () => {
	const failedCall = call("e1", "edit", { path: "src/a.ts", oldText: "old" });
	const successCall = call("e2", "edit", { path: "src/a.ts", oldText: "new" });
	const otherCall = call("e3", "edit", { path: "src/b.ts", oldText: "missing" });
	const messages: UiMessage[] = [{ id: "a", role: "assistant", content: [failedCall] }, result("e1", undefined, true), { id: "b", role: "assistant", content: [otherCall, successCall] }, result("e3", undefined, true), result("e2", { diff: "-1 old\n+1 new" })];
	expect([...retriedEditIds(matchToolResults(messages))]).toEqual(["tool:a:e1"]);
});

test("inline diff preview stops at the line cap instead of dumping the file", () => {
	const lines: ChangeLine[] = Array.from({ length: 213 }, (_, index) => ({ marker: "+", newLine: index + 1, text: `line ${index + 1}` }));
	const preview = clampDiffPreview(lines);
	expect(preview).toHaveLength(EDIT_WRITE_PREVIEW_LINES);
	expect(preview.at(-1)?.text).toBe(`line ${EDIT_WRITE_PREVIEW_LINES}`);
	// 少于上限时原样返回，调用方据此决定是否显示「展开其余 N 行」。
	expect(clampDiffPreview(lines.slice(0, 3))).toHaveLength(3);
});

test("preview drops trailing context so it does not fake a fold at the cut", () => {
	const add = (n: number): ChangeLine => ({ marker: "+", newLine: n, text: `add ${n}` });
	const context = (n: number): ChangeLine => ({ marker: " ", newLine: n, text: `context ${n}` });
	// 上限落在上下文行中间：末尾未改动行不能留，否则会渲染成「后面 N 行」折叠行。
	const mixed = [...Array.from({ length: 10 }, (_, index) => add(index + 1)), context(11), context(12), context(13), add(14), add(15)];
	expect(clampDiffPreview(mixed).map((line) => line.text)).toEqual(Array.from({ length: 10 }, (_, index) => `add ${index + 1}`));
	// 全是上下文（无标记的纯文本 diff）时仍按行数截断，不能切出空预览。
	expect(clampDiffPreview(Array.from({ length: 20 }, (_, index) => context(index + 1)))).toHaveLength(EDIT_WRITE_PREVIEW_LINES);
});

test("OMP tool results preserve native unified hunks, file identity and line numbers", async () => {
	const { projectMessage } = await import("../../server/omp/presentation.js");
	const diff = "@@ -8,2 +9,2 @@\n unchanged\n-old\n+new";
	const message = projectMessage({ role: "toolResult", toolCallId: "e", toolName: "edit", content: [], details: {
		path: "src/main.ts", diff, firstChangedLine: 10, oldText: "unrelated source content",
	} }, 0);
	expect(message?.details).not.toHaveProperty("oldText");
	const change = editWriteChange(call("e", "edit", { input: "native edit" }), message);
	expect(change).toMatchObject({ path: "src/main.ts", firstChangedLine: 10, added: 1, removed: 1 });
	expect(change?.hunks[0]?.lines).toEqual([{ marker: " ", oldLine: 8, newLine: 9, text: "unchanged" }, { marker: "-", oldLine: 9, text: "old" }, { marker: "+", newLine: 10, text: "new" }]);
	const multi = projectMessage({ role: "toolResult", toolCallId: "m", toolName: "apply_patch", content: [],
		details: { perFileResults: [{ path: "one", diff }, { path: "two", diff, newText: "hidden" }] } }, 0);
	expect(multi?.details).toMatchObject({ perFileResults: [{ path: "one", diff }, { path: "two", diff }] });
	expect(JSON.stringify(multi)).not.toContain("hidden");
});

test("parallel, pending, unchanged or later-turn edits do not certify a retry", () => {
	const a = call("same", "edit", { path: "src/a" });
	const b = call("next", "edit", { path: "src/a" });
	const user: UiMessage = { id: "u", role: "user", content: [] };
	const first: UiMessage = { id: "a", role: "assistant", content: [a] };
	const second: UiMessage = { ...first, id: "b", content: [b] };
	const fail = result("same", undefined, true);
	const done = result("next", { path: "src/a" });
	for (const events of [
		[{ ...first, content: [a, b] }, fail, done],
		[first, fail, user, second, done],
		[first, fail, second, result("next", { unchanged: true })],
		[first, fail, second, result("next", { proposal: "pending" })],
		[first, fail, second, result("next", { touchesNoFiles: true })],
	]) expect(retriedEditIds(matchToolResults(events)).size).toBe(0);
	const attempts = [first, fail, user, { ...first, id: "again" }, { ...fail, id: "fail2" }, second, done];
	expect([...retriedEditIds(matchToolResults(attempts))]).toEqual(["tool:again:same"]);
});

test("a batch cannot drop the enclosing non-file or uncommitted status", () => {
	const edit = call("batch", "edit", { path: "not-applied" });
	for (const flag of [{ skipped: true }, { proposal: "pending" }, { proposal: "discarded" }, { touchesNoFiles: true }, { timedOut: true }, { cancelled: true }]) {
		const r = result("batch", { ...flag, perFileResults: [{ path: "preview.ts", diff: "+1 proposed" }] });
		expect(toolFiles(edit, r)).toEqual([]);
		expect(turnChanges([{ id: "u", role: "user", content: [] }, { id: "a", role: "assistant", content: [edit] }, r], "/")).toEqual([]);
	}
});
