import { expect, test } from "vitest";
import type { UiMessage } from "../../server/protocol.js";
import { changedWords, foldDiff, parseUnifiedDiff, turnChanges, reviewTurns, turnChangeSummaries } from "../../web/src/changes.js";

test("the current OMP turn includes only finished changes and advances on the next real user message", () => {
	const messages: UiMessage[] = [
		{ id: "u1", role: "user", content: [] },
		{ id: "a1", role: "assistant", content: [{ type: "toolCall", id: "old", name: "write", argumentsText: '{"path":"old.txt","content":"old"}' }] },
		{ id: "r1", role: "toolResult", toolCallId: "old", content: [] },
		{ id: "u2", role: "user", content: [] },
		{ id: "a2", role: "assistant", content: [
			{ type: "toolCall", id: "edit", name: "edit", argumentsText: '{"path":"./current.ts"}' },
			{ type: "toolCall", id: "pending", name: "write", argumentsText: '{"path":"pending.txt"}' },
			{ type: "toolCall", id: "failed", name: "write", argumentsText: '{"path":"failed.txt"}' },
		] },
		{ id: "r2", role: "toolResult", toolCallId: "edit", content: [], details: { diff: "-3 before\n+3 after" } },
		{ id: "r3", role: "toolResult", toolCallId: "failed", isError: true, content: [] },
		{ id: "notification", role: "custom", customType: "status", content: [] },
	];
	const files = turnChanges(messages, "/repo");
	expect(files).toMatchObject([{ path: "current.ts", added: 1, removed: 1, toolIds: ["edit"], lines: [{ text: "before" }, { text: "after" }] }]);
	expect(turnChangeSummaries(reviewTurns(messages, "/repo"), false).get("a2")?.files).toEqual(files);
	// A repeated call + result pair during history reconciliation is still
	// a single edit. Multiple successful files within one call stay distinct.
	messages.push(messages[4], messages[5]);
	expect(turnChanges(messages, "/repo")).toEqual(files);
	messages.push({ id: "u3", role: "user", content: [] });
	expect(turnChanges(messages, "/repo")).toEqual([]);
});

test("native multi-file patches use the successful per-file paths and diffs", () => {
	const messages: UiMessage[] = [
		{ id: "u", role: "user", content: [] },
		{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "patch", name: "apply_patch", argumentsText: "{}" }] },
		{ id: "r", role: "toolResult", toolCallId: "patch", content: [], isError: true, details: { perFileResults: [
			{ path: "/repo/a.ts", diff: "@@ -1 +1 @@\n-old\n+new" },
			{ path: "skipped.ts", isError: true, errorText: "conflict" },
			{ path: "b.ts", diff: "+2 more", diffTruncated: true },
		] } },
	];
	expect(turnChanges(messages, "/repo")).toMatchObject([
		{ path: "a.ts", added: 1, removed: 1, counted: true, toolIds: ["patch"] },
		{ path: "b.ts", counted: false, truncated: true, toolIds: ["patch"] },
	]);
});

test("patch parser distinguishes source header text, renames and binary files", () => {
	const files = parseUnifiedDiff('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -4,2 +4,2 @@\n--- source\n+++ source\n keep\ndiff --git a/old.md b/new.md\nsimilarity index 100%\nrename from old.md\nrename to new.md\ndiff --git a/img.png b/img.png\nBinary files a/img.png and b/img.png differ\n');
	expect(files).toHaveLength(3);
	expect(files[0]).toMatchObject({ path: "a.ts", added: 1, removed: 1, lines: [{ marker: "-", oldLine: 4, text: "-- source" }, { marker: "+", newLine: 4, text: "++ source" }, { marker: " ", oldLine: 5, newLine: 5, text: "keep" }] });
	expect(files[1]).toMatchObject({ oldPath: "old.md", path: "new.md" });
	expect(files[2].binary).toBe(true);
});

test("quoted paths and deletions keep the real path", () => {
	const [file] = parseUnifiedDiff('diff --git "a/a\\tb.md" "b/a\\tb.md"\n--- "a/a\\tb.md"\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n');
	expect(file.path).toBe("a\tb.md"); expect(file.removed).toBe(1);
});

test("a clipped hunk affects only its own file and never reports partial totals", () => {
	const patch = [
		"diff --git a/partial b/partial", "@@ -1,3 +1,3 @@", " context", "-before", "+after",
		"diff --git a/full b/full", "@@ -1 +1 @@", "-old", "\\ No newline at end of file", "+new", "\\ No newline at end of file",
		"diff --git a/last b/last", "@@ -0,0 +1,4 @@", "+one",
	].join("\r\n");
	expect(parseUnifiedDiff(patch)).toMatchObject([
		{ path: "partial", counted: false, truncated: true, lines: [{ text: "context" }, { text: "before" }, { text: "after" }] },
		{ path: "full", counted: true, added: 1, removed: 1, lines: [{ text: "old" }, { text: "new" }] },
		{ path: "last", counted: false, truncated: true, lines: [{ newLine: 1, text: "one" }] },
	]);
});

test("Review keeps visible rows but omits counts for incomplete native hunks", () => {
	const diff = "@@ -3,2 +3,3 @@\n-old\n+replacement\n@@ -30 +31 @@\n-before\n+after";
	const messages: UiMessage[] = [
		{ id: "u", role: "user", content: [] },
		{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "t", name: "edit" }] },
		{ id: "r", role: "toolResult", toolCallId: "t", details: { path: "a.ts", diff }, content: [] },
	];
	expect(turnChanges(messages, "/repo")).toMatchObject([{
		path: "a.ts", counted: false, truncated: true, lines: [
			{ oldLine: 3, text: "old" }, { newLine: 3, text: "replacement" },
			{ oldLine: 30, text: "before" }, { newLine: 31, text: "after" },
		],
	}]);
});

test("context folding retains three lines on both sides and is lossless", () => {
	const lines = Array.from({ length: 30 }, (_, n) => ({ marker: n === 0 || n === 29 ? "+" as const : " " as const, text: String(n) }));
	const rows = foldDiff(lines);
	expect(rows.find(row => row.kind === "gap")).toEqual({ kind: "gap", start: 4, end: 26 });
	expect(rows.flatMap(row => row.kind === "line" ? [row.index] : Array.from({ length: row.end - row.start }, (_, n) => row.start + n))).toEqual(lines.map((_, n) => n));
});

test("word highlight preserves shared prefix and suffix, including Unicode", () => {
	expect(changedWords("const 名称 = newer;", "const 名称 = older;")).toEqual([{ text: "const 名称 = ", changed: false }, { text: "newer", changed: true }, { text: ";", changed: false }]);
});

test("word diff leaves shared interior words unhighlighted", () => {
	const parts = changedWords("old + stable + before", "new + stable + after");
	expect(parts).toEqual([{ text: "old", changed: true }, { text: " + stable + ", changed: false }, { text: "before", changed: true }]);
});

test("completed turns keep separate summaries and native notifications stay in their turn", () => {
	const messages: import("../../server/protocol.js").UiMessage[] = [
		{ id: "u1", role: "user", content: [{ type: "text", text: "first" }] },
		{ id: "a1", role: "assistant", content: [{ type: "toolCall", id: "t1", name: "edit", argumentsText: '{"path":"a.ts","oldText":"before","newText":"after"}' }] },
		{ id: "r1", role: "toolResult", toolCallId: "t1", content: [] },
		{ id: "notification", role: "custom", customType: "status", content: [] },
		{ id: "done1", role: "assistant", content: [{ type: "text", text: "done" }] },
		{ id: "u2", role: "user", content: [{ type: "text", text: "second" }] },
		{ id: "a2", role: "assistant", content: [{ type: "toolCall", id: "t2", name: "edit", argumentsText: '{"path":"b.ts","oldText":"before","newText":"after"}' }] },
		{ id: "r2", role: "toolResult", toolCallId: "t2", isError: true, content: [] },
	];
	const summaries = turnChangeSummaries(reviewTurns(messages, "/repo"), true);
	expect([...summaries.keys()]).toEqual(["done1"]);
	expect(summaries.get("done1")?.files[0]).toMatchObject({ path: "a.ts", counted: false, unlocated: true, lines: [{ text: "before" }, { text: "after" }] });
	expect([...turnChangeSummaries(reviewTurns(messages, "/repo"), false).keys()]).toEqual(["done1"]);
});
