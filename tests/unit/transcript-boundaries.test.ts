import { describe, expect, it } from "vitest";
import type { UiMessage } from "../../server/protocol.js";
import { hasThought, isEmptyReply, replyText, thinkingText } from "../../web/src/assistant-content.js";
import { buildTranscript, streamTranscript, type Work } from "../../web/src/chat-transcript.js";
import { reviewTurns, turnChangeSummaries } from "../../web/src/changes.js";
import { questionPreviewText } from "../../web/src/question-markers.js";

const prose = (id: string, text: string, role = "assistant"): UiMessage => ({ id, role, content: [{ type: "text", text }] });
const tool = (id: string): UiMessage => ({ id, role: "assistant", content: [{ type: "toolCall", id: "read-" + id, name: "read" }] });
const result = (id: string): UiMessage => ({ ...prose("r-" + id, id, "toolResult"), toolCallId: "read-" + id });
const work = (model: ReturnType<typeof buildTranscript>, id: string) => model.parts.get(id)?.find((part): part is Work => part.kind === "work");

it("strips Markdown delimiters in question titles, preserving names and version numbers", () => {
	expect(questionPreviewText("你选了 **1：平台研究工具**，开始写 `tools.py`。")).toBe("你选了 1：平台研究工具，开始写 tools.py。");
	expect(questionPreviewText("读取 agent_runtime.py 和 [说明](https://example.com)")).toBe("读取 agent_runtime.py 和 说明");
	expect(questionPreviewText("19.5.1 - test")).toBe("19.5.1 - test");
});

it("copies visible Markdown without folded model content or tool arguments", () => {
	const reply = prose("a", "附加内容</think>\n**现在开始实现**");
	expect(replyText(reply)).toBe("**现在开始实现**");
	expect(replyText(prose("a", "附加内容</think>"))).toBe("");
	reply.content.push(...tool("b").content, { type: "thinking", thinking: "notes" }, { type: "text", text: "Done" });
	expect(replyText(reply)).toBe("**现在开始实现**\nDone");
});

it("respects an explicit summary even when it is empty, and keeps restricted placeholders", () => {
	const block = { type: "thinking", thinking: "raw", displaySummary: "summary" };
	expect(thinkingText(block)).toBe("summary");
	expect(hasThought({ type: "thinking", displaySummary: "summary" })).toBe(true);
	expect(hasThought({ ...block, displaySummary: "" })).toBe(false);
	expect(thinkingText({ ...block, redacted: true })).toBe("");
	expect(hasThought({ ...block, redacted: true })).toBe(true);
});

it("keeps empty failures and truncated replies visible", () => {
	const empty: UiMessage = { id: "a", role: "assistant", content: [] };
	expect(isEmptyReply({ ...empty, stopReason: "length" })).toBe(false);
	expect(isEmptyReply({ ...empty, errorMessage: "error" })).toBe(false);
	expect(isEmptyReply({ ...empty, content: [{ type: "text", text: "", truncated: true }] })).toBe(false);
	expect(isEmptyReply({ ...empty, content: [{ type: "thinking", thinking: "", redacted: true }] })).toBe(false);
});

describe("execution boundaries", () => {
	it("keeps Review and reply actions on the last visible reply through empty retries", () => {
		const messages = [prose("u", "Edit", "user"), {
			...tool("a"), content: [{ type: "toolCall", name: "edit", id: "read-a", argumentsText: '{"path":"real.ts"}' }],
		}, { ...result("a"), details: { diff: "-1 old\n+1 new" } }, prose("answer", "Done")];
		const hidden: UiMessage[] = [prose("empty", "   "), { ...prose("retry", ""), stopReason: "aborted" }];
		const check = (replies: UiMessage[], id: string) => {
			const transcript = [...messages, ...replies];
			expect(buildTranscript(transcript).current.lastReply?.id).toBe(id);
			expect([...turnChangeSummaries(reviewTurns(transcript, "/repo"), false).keys()]).toEqual([id]);
		};
		check(hidden, "answer");
		check([...hidden, { id: "limit", role: "assistant", content: [], stopReason: "length" }], "limit");
	});

	it("preserves all answer bodies even in older turns", () => {
		const messages = [prose("u", "Question", "user"), prose("a", "One"), prose("b", "Two"), prose("u2", "Next", "user")];
		const model = buildTranscript(messages);
		expect([...model.parts.keys()]).toEqual(["a", "b"]);
		expect(model.turns.get("a")?.lastReply).toBe(messages[2]);
		expect(model.current.lastReply).toBeUndefined();
		expect(model.owners.size).toBe(0);
	});

	it("keeps a turn together across a time separator but starts a new group", () => {
		const model = buildTranscript([tool("a"), result("a"), tool("b"), tool("c")], new Set([2, 100]));
		expect([...model.owners]).toEqual([["c", "b"]]);
		expect(model.turns.get("a")).toBe(model.turns.get("b"));
	});

	it("keeps labeled and sibling entries independently navigable", () => {
		for (const props of [{ label: "bookmark" }, { siblings: { index: 0, count: 2 } }]) {
			const model = buildTranscript([tool("a"), { ...tool("b"), ...props }]);
			expect(work(model, "b")?.owner).toBe("b");
		}
	});

	it("separates known changes of model and tolerates missing legacy models", () => {
		const a = { ...tool("a"), model: "first" };
		const b = { ...tool("b"), model: "second" };
		expect(buildTranscript([a, b]).owners.has("b")).toBe(false);
		expect(buildTranscript([a, tool("b")]).owners.get("b")).toBe("a");
	});

	it("orders parallel calls by content position and pairs results by ID", () => {
		const batch = tool("a");
		batch.content.push(...tool("b").content, ...tool("c").content);
		const model = buildTranscript([batch, result("b"), result("c"), result("a")]);
		expect([...model.parts.keys()]).toEqual(["a"]);
		expect(work(model, "a")?.actions.map(a => [a.index, a.result?.id])).toEqual([[0, "r-a"], [1, "r-b"], [2, "r-c"]]);
	});

	it("prevents duplicate rows when a stream has already been persisted", () => {
		const history = buildTranscript([tool("a"), result("a")]);
		expect(streamTranscript(history, tool("a"))).toBe(history);
	});

	it("retains the same disclosure slot when a missing leading action arrives", () => {
		const user = prose("u", "Check", "user");
		const live = streamTranscript(buildTranscript([user]), tool("b"));
		const final = buildTranscript([user, tool("a"), result("a"), tool("b"), result("b")]);
		expect(work(live, "b")?.slot).toBe("work-after:u");
		expect(work(final, "a")?.slot).toBe(work(live, "b")?.slot);
	});

	it("does not move a leading action's following text into a previous group", () => {
		const mixed = { ...tool("b"), content: [...tool("b").content, ...prose("b", "Answer").content, ...tool("c").content] };
		const model = buildTranscript([tool("a"), mixed, tool("d")]);
		expect(model.toolOwners.get("tool:b:read-b")).toBe("a");
		expect(model.parts.get("b")?.map(part => part.kind)).toEqual(["body", "work"]);
		expect(model.owners.get("d")).toBe("b");
		expect(model.owners.has("b")).toBe(false);
	});
});
