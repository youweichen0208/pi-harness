import { describe, expect, it } from "vitest";
import { groupBashMessages, withStreamingMessage } from "../../web/src/bash-groups.js";
import { compactCommandLabel, commandRecordLabel, commandDuration } from "../../web/src/bash-presentation.js";
import type { UiMessage } from "../../server/protocol.js";
const call = (id: string): UiMessage => ({ id, role: "assistant", content: [{ type: "toolCall", id: `tool-${id}`, name: "bash", argumentsText: '{"command":"pwd"}' }] });
const result = (id: string): UiMessage => ({ id: `result-${id}`, role: "toolResult", toolCallId: `tool-${id}`, content: [{ type: "text", text: "/tmp" }] });

describe("command groups", () => {
	it("merges consecutive assistant calls across results without changing source messages", () => {
		const messages = [call("a"), result("a"), call("b"), result("b"), call("c")];
		const before = JSON.stringify(messages);
		const groups = groupBashMessages(messages);
		expect(groups.projected.get("a")?.content.map((block) => block.type === "toolCall" ? block.id : undefined)).toEqual(["tool-a", "tool-b", "tool-c"]);
		expect([...groups.owners]).toEqual([["b", "a"], ["c", "a"]]);
		expect(JSON.stringify(messages)).toBe(before);
	});
	it("respects user, prose, edit, error, history and event boundaries", () => {
		for (const separator of [
			{ id: "user", role: "user", content: [{ type: "text", text: "continue" }] },
			{ id: "text", role: "assistant", content: [{ type: "text", text: "next" }] },
			{ id: "edit", role: "assistant", content: [{ type: "toolCall", id: "edit", name: "edit" }] },
			{ id: "aborted", role: "assistant", stopReason: "aborted", content: [{ type: "toolCall", id: "x", name: "bash" }] },
		] as UiMessage[]) expect(groupBashMessages([call("a"), separator, call("b")]).owners.has("b")).toBe(false);
		expect(groupBashMessages([call("a"), call("b")], 1).owners.size).toBe(0);
		expect(groupBashMessages([call("a"), call("b")], 0, new Set([1])).owners.size).toBe(0);
	});
	it("keeps reads outside command groups and prevents merging across them", () => {
		const thinking: UiMessage = { id: "t", role: "assistant", content: [{ type: "thinking", thinking: "check" }, { type: "toolCall", id: "read", name: "read" }] };
		const reply: UiMessage = { id: "r", role: "assistant", content: [{ type: "thinking", thinking: "done" }, { type: "text", text: "Found it." }] };
		const groups = groupBashMessages([call("a"), result("a"), thinking, reply]);
		expect(groups.owners.has("t")).toBe(false);
		expect(groups.projected.get("a")?.content.map(block => block.type)).toEqual(["toolCall", "thinking"]);
		expect(groups.projected.get("t")?.content.map(block => block.type)).toEqual(["toolCall"]);
		expect(groups.projected.has("r")).toBe(false);
		expect(groupBashMessages([call("a"), thinking, call("b")]).owners.has("b")).toBe(false);
	});
	it("merges bash_task control calls into the same command list", () => {
		const task: UiMessage = { id: "t", role: "assistant", content: [{ type: "toolCall", id: "tool-t", name: "bash_task", argumentsText: '{"action":"list"}' }] };
		const groups = groupBashMessages([call("a"), result("a"), task, result("t"), call("b")]);
		expect(groups.owners.get("t")).toBe("a");
		expect(groups.owners.get("b")).toBe("a");
		expect(groups.projected.get("a")?.content.map(block => block.type === "toolCall" ? block.id : undefined)).toEqual(["tool-a", "tool-t", "tool-b"]);
	});
	it("keeps live thinking in its original message until thinking ends", () => {
		const settled = groupBashMessages([call("a"), result("a")]);
		const live = withStreamingMessage(settled, [call("a"), result("a")], { id: "s", role: "assistant", content: [{ type: "thinking", thinking: "…" }] });
		expect(live.owners.has("s")).toBe(false);
		expect(live).toBe(settled);
		expect(settled.owners.has("s")).toBe(false);
		expect(withStreamingMessage(settled, [], null)).toBe(settled);
	});
	it("shortens path interiors and multiline headers while preserving executable and leaf", () => {
		expect(compactCommandLabel("cat /Users/alice/projects/app/config.json")).toBe("cat …/config.json");
		expect(compactCommandLabel("python3 - <<'PY'\nprint(1)\nPY")).toBe("python3 - <<'PY'");
		expect(compactCommandLabel("git status --short")).toBe("git status --short");
	});
});

it("keeps the filename and omits only an unquoted trailing stderr redirect", () => {
	const command = "git show feat/hermes-design-package:docs/architecture/decisions/progress.json 2>/dev/null";
	expect(compactCommandLabel(command)).toBe("git show feat/hermes-design-package:docs/…/progress.json");
	expect(compactCommandLabel(command)).not.toContain("/dev/null");
	expect(commandRecordLabel(command)).toBe("progress.json");
	expect(commandRecordLabel(command.replace("progress.json", "ARCHITECTURE.md"))).toBe("ARCHITECTURE.md");
	for (const literal of ["echo 'text 2>/dev/null'", 'echo "text 2>/dev/null"', 'echo "unterminated 2>/dev/null', "echo x && cat f 2>/dev/null"]) expect(compactCommandLabel(literal)).toBe(literal);
	expect(commandDuration(0)).toBe("<0.1s");
	expect(commandDuration(99)).toBe("<0.1s");
	expect(commandDuration(100)).toBe("0.1s");
});

it("formats long thinking as minutes", async () => {
	const { elapsedLabel } = await import("../../web/src/bash-presentation.js");
	expect([elapsedLabel(3), elapsedLabel(59.6), elapsedLabel(77), elapsedLabel(3725)]).toEqual(["3s", "1m 0s", "1m 17s", "1h 2m"]);
});

it("does not absorb a length-limited thinking reply into a successful tool group", () => {
	const limited: UiMessage = { id: "limited", role: "assistant", stopReason: "length", content: [{ type: "thinking", thinking: "Budget exhausted" }] };
	const groups = groupBashMessages([call("a"), result("a"), limited]);
	expect(groups.owners.has("limited")).toBe(false);
	expect(groups.owner).toBeUndefined();
});

describe("knowledge groups", () => {
	const knowledge = (id: string): UiMessage => ({ id, role: "assistant", content: [{ type: "toolCall", id: `tool-${id}`, name: "source_read", argumentsText: "{}" }] });
	it("keeps consecutive knowledge calls together across results and streaming", () => {
		const history = [knowledge("a"), result("a")];
		const groups = withStreamingMessage(groupBashMessages(history), history, knowledge("b"));
		expect(groups.owners.get("b")).toBe("a");
		expect(groups.sources.get("tool-b")).toBe("b");
		expect(groups.projected.get("a")?.content).toHaveLength(2);
	});
	it("does not cross prose, user, thinking or other tools", () => {
		for (const boundary of [call("shell"), { id: "text", role: "assistant", content: [{ type: "text", text: "answer" }] }, { id: "user", role: "user", content: [] }, { id: "thought", role: "assistant", content: [{ type: "thinking", thinking: "next" }] }] as UiMessage[]) {
			expect(groupBashMessages([knowledge("a"), boundary, knowledge("b")]).owners.has("b")).toBe(false);
		}
		expect(groupBashMessages([call("a"), knowledge("b")]).owners.has("b")).toBe(false);
	});
});
