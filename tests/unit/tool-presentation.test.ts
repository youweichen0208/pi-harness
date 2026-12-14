import { expect, it } from "vitest";
import { emptyToolResult, grepSummary, readTarget, readSkill } from "../../web/src/tool-presentation.js";
import { workDuration, actionSummary, type Action } from "../../web/src/chat-transcript.js";
import type { UiMessage } from "../../server/protocol.js";

const result = (text: string): UiMessage => ({ id: "r", role: "toolResult", durationMs: 120, content: [{ type: "text", text }] });

function action(name: string, output?: UiMessage): Action {
	return { key: name, index: 0, source: { id: "a", role: "assistant", content: [] }, block: { type: "toolCall", id: name, name }, result: output };
}
it("summarizes searches together and identifies skill targets", () => {
	expect(actionSummary([action("grep", result("a.ts:1:x")), action("find", result("a.ts")), action("read", result("x"))])).toBe("Explored files");
	expect(readSkill({ type: "toolCall", name: "read", id: "t" }, "skill://engineering")?.name).toBe("engineering");
	expect(readTarget({ path: "/Users/test/project/a.tsx:raw:12-35" })).toEqual({ path: "/Users/test/project/a.tsx", start: 12, lines: "#L12-35" });
	expect(readTarget({ path: "a.cpp", offset: 20, limit: 10 }).lines).toBe("#L20-29");
	expect(readTarget({ path: "a.cpp:20+10" }).lines).toBe("#L20-29");
	expect(readTarget({ path: "http://localhost:8100" }).path).toBe("http://localhost:8100");
});
it("uses native grep counts over formatted lines and marks partial results", () => {
	const output = result("# one.ts\n*2|one\n...\n*4|two\n# two.ts\n*7|three");
	expect(grepSummary({ ...output, details: { matchCount: 3 } })).toEqual({ key: "grepMatches", n: 3 });
	expect(grepSummary({ ...output, details: { matchCount: 3, truncated: true } })).toEqual({ key: "grepPartialMatches", n: 3 });
	expect(grepSummary({ ...output, details: { matchCount: 0 } })).toEqual({ key: "grepMatches", n: 0 });
	expect(grepSummary({ ...output, isError: true })).toBeUndefined();
});

it("retains legacy grep results and falls back to lines on unknown output", () => {
	expect(grepSummary(result("src/app.ts:8:TODO\n"))).toEqual({ key: "grepOneMatch", n: 1 });
	expect(grepSummary(result("No matches found"))).toEqual({ key: "grepMatches", n: 0 });
	expect(grepSummary(result("没有匹配"))).toEqual({ key: "grepMatches", n: 0 });
	expect(grepSummary({ ...result("opaque\noutput"), details: { matchCount: -1 } })).toEqual({ key: "toolLineCount", n: 2 });
});

it("counts only confirmed empty results and complete measured durations", () => {
	const empty = result("No matching tools found.");
	const failed = { ...empty, isError: true };
	expect(emptyToolResult(empty)).toBe(true);
	expect(emptyToolResult(failed)).toBe(false);
	expect(workDuration([action("a", empty), action("b", failed)])).toBeUndefined();
	expect(workDuration([action("a", { ...empty, timestamp: 700 }), action("b")])).toBeUndefined();
	expect(emptyToolResult({ ...empty, toolOutputUrl: "/full" })).toBe(false);
	expect(emptyToolResult({ ...empty, content: [{ type: "image" }] })).toBe(false);
});

it("measures parallel operations by their actual enclosing span regardless of result order", () => {
	const slow = action("a", { ...result("a"), timestamp: 5000, durationMs: 4000 });
	const fast = action("b", { ...result("b"), timestamp: 4500, durationMs: 2000 });
	expect(workDuration([slow, fast])).toBe(4000);
	expect(workDuration([fast, slow])).toBe(4000);
	expect(workDuration([slow, fast], new Map([["b", { startedAt: 500, completedAt: 1200 }]]))).toBe(4500);
});
