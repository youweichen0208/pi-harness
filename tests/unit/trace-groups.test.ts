import { expect, it } from "vitest";
import { cardStage, emptyToolResult, summarizeTrace } from "../../web/src/trace-groups.js";
import type { UiMessage } from "../../server/protocol.js";

const result = (text: string): UiMessage => ({ id: "r", role: "toolResult", durationMs: 120, content: [{ type: "text", text }] });

it("classifies adjacent search and skill calls independently of their arguments", () => {
	expect(cardStage("find")).toBe(cardStage("tool_search"));
	expect(cardStage("read", { name: "engineering" })).toBe("traceSkill");
	expect(cardStage("read")).toBeUndefined();
});

it("counts only confirmed empty results and complete measured durations", () => {
	const empty = result("No matching tools found.");
	const failed = { ...empty, isError: true };
	const views = [empty, failed].map(result => ({ result, streaming: false }));
	expect(summarizeTrace(views)).toEqual({ count: 2, failed: 1, empty: 1, durationMs: 240 });
	expect(summarizeTrace([...views, { streaming: true }]).durationMs).toBeUndefined();
	expect(emptyToolResult({ ...empty, toolOutputUrl: "/full" })).toBe(false);
	expect(emptyToolResult({ ...empty, content: [{ type: "image" }] })).toBe(false);
});
