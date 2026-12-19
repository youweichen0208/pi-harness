import { describe, expect, it } from "vitest";
import { buildSearchHits } from "../../web/src/search-text.js";
import { buildTranscript, streamTranscript, actionSummary, latestCall, workDuration, type Work } from "../../web/src/chat-transcript.js";
import { durationText } from "../../web/src/tool-presentation.js";
import { compactCommandLabel } from "../../web/src/bash-presentation.js";
import type { UiMessage } from "../../server/protocol.js";
const call = (id: string): UiMessage => ({ id, role: "assistant", content: [{ type: "toolCall", id: `tool-${id}`, name: "bash", argumentsText: '{"command":"pwd"}' }] });
const result = (id: string): UiMessage => ({ id: `result-${id}`, role: "toolResult", toolCallId: `tool-${id}`, content: [{ type: "text", text: "/tmp" }] });

function work(model: ReturnType<typeof buildTranscript>, id: string) {
	return model.parts.get(id)!.find((part): part is Work => part.kind === "work")!;
}

describe("native transcript", () => {
	it("merges calls across results without changing source messages", () => {
		const messages = [call("a"), result("a"), call("b"), result("b"), call("c")];
		const before = JSON.stringify(messages);
		const model = buildTranscript(messages);
		expect(work(model, "a").actions.map(a => a.key)).toEqual(["tool:a:tool-a", "tool:b:tool-b", "tool:c:tool-c"]);
		expect([...model.owners]).toEqual([["b", "a"], ["c", "a"]]);
		expect(JSON.stringify(messages)).toBe(before);
	});
	it("keeps repeated provider IDs separate in history, search and streaming", () => {
		const first = call("a"), second = { ...first, id: "b" }, third = { ...first, id: "c" };
		const between: UiMessage = { id: "u", role: "user", content: [] };
		const old = result("a"), next = { ...old, id: "next" };
		const messages = [first, old, between, { ...old, id: "orphan" }, second, next,
			{ ...old, id: "wrong-tool", toolName: "write" }, { ...between, id: "last" }];
		const model = streamTranscript(buildTranscript(messages), third);
		expect(work(model, "a").actions[0].result).toBe(old);
		expect(work(model, "b").actions[0].result).toBe(next);
		expect(work(model, "c").actions[0].result).toBeUndefined();
		expect(new Set(["a", "b", "c"].map(id => work(model, id).key)).size).toBe(3);
		expect(buildSearchHits(messages, "/tmp").map(hit => hit.messageId)).toEqual([old.id, next.id]);
	});
	it("keeps manual disclosure on commit but separates later occurrences of the same provider call ID", () => {
		const user: UiMessage = { id: "u", role: "user", content: [] };
		const history = buildTranscript([user]);
		const draft = { ...call("a"), id: "streaming" };
		const choice = () => work(streamTranscript(history, draft), draft.id).actions[0].disclosureId;
		const before = choice();
		expect(before).toBeDefined();
		expect(choice()).toBe(before);
		const saved = buildTranscript([user, call("a"), result("a"),
			{ ...draft, id: "repeated" }, { ...user, id: "next" }, { ...draft, id: "later" }]);
		const ids = [...work(saved, "a").actions, ...work(saved, "later").actions].map(a => a.disclosureId);
		expect(ids[0]).toBe(before);
		expect(new Set(ids).size).toBe(3);
	});
	it("keeps earlier timings when a second invocation streams with the same ID", () => {
		const first = { ...result("a"), completedAt: 2000, durationMs: 1000 };
		const history = buildTranscript([call("a"), first]);
		const repeat = streamTranscript(history, { ...call("a"), id: "b" });
		const actions = work(repeat, "a").actions;
		expect(actions.map(action => latestCall(action, repeat.callOccurrences))).toEqual([false, true]);
		expect(latestCall(actions[0], history.callOccurrences)).toBe(true);
		const times = new Map([["tool-a", { startedAt: 3000, completedAt: 4000 }]]);
		expect(workDuration(actions, times, repeat.callOccurrences)).toBe(3000);
	});
	it("keeps disclosure choices by position while Pi repairs duplicate IDs", () => {
		const user: UiMessage = { id: "u", role: "user", content: [] };
		const first = call("a").content[0];
		const draft = { ...call("a"), content: [first, first] };
		const live = work(streamTranscript(buildTranscript([user]), draft), draft.id).actions;
		const saved = work(buildTranscript([user, { ...draft, content: [first, { ...first, id: "repaired" }] }]), draft.id).actions;
		expect(live[0].key).not.toBe(live[1].key);
		expect(live[0].disclosureId).not.toBe(live[1].disclosureId);
		expect(live[0].disclosureSlot).not.toBe(live[1].disclosureSlot);
		expect(live.map(action => action.disclosureSlot)).toEqual(saved.map(action => action.disclosureSlot));
		const replacement = work(buildTranscript([user, call("b")]), "b").actions[0];
		expect(replacement.disclosureSlot).not.toBe(live[0].disclosureSlot);
		expect(replacement.disclosureId).not.toBe(live[0].disclosureId);
	});
	it("respects user, prose, question, error, history and event boundaries", () => {
		for (const separator of [
			{ id: "user", role: "user", content: [{ type: "text", text: "continue" }] },
			{ id: "text", role: "assistant", content: [{ type: "text", text: "next" }] },
			{ id: "ask", role: "assistant", content: [{ type: "toolCall", id: "ask", name: "ask" }] },
			{ id: "plan", role: "assistant", content: [{ type: "toolCall", id: "plan", name: "request_plan_mode" }] },
			{ ...call("aborted"), stopReason: "aborted" },
			{ ...call("err"), stopReason: "error" },
			{ id: "c", role: "custom", content: [{ type: "text", text: "event" }] },
		] as UiMessage[]) expect(buildTranscript([call("a"), separator, call("b")]).owners.has("b")).toBe(false);
		expect(buildTranscript([call("a"), call("b")], new Set([1])).owners.size).toBe(0);
	});
	it("closes planning work at a proposal or the end of the archived context", () => {
		const proposal = { ...call("p"), content: [{ ...call("p").content[0], name: "propose" }] };
		const planning = [call("a"), result("a"), proposal, result("p")];
		const review = buildTranscript(planning);
		expect(review.tail).toBeUndefined();
		expect(work(review, "a").actions).toHaveLength(2);
		expect(streamTranscript(review, call("after")).owners.has("after")).toBe(false);
		const archived = planning.slice(0, 2).map(m => ({ ...m, archived: true }));
		expect(buildTranscript(archived).tail).toBeUndefined();
		expect(buildTranscript([...archived, call("execution")]).owners.has("execution")).toBe(false);
	});
	it("only describes recorded file outcomes as edits", () => {
		const block = { type: "toolCall", id: "write", name: "write", argumentsText: '{"path":"a.ts"}' } as const;
		const action = { key: "tool:write", index: 0, source: call("a"), block };
		expect(actionSummary([action])).toBe("Tool calls");
		for (const details of [{ proposal: "pending" }, { proposal: "discarded" }, { touchesNoFiles: true }, { skipped: true }]) {
			expect(actionSummary([{ ...action, result: { ...result("a"), details } }])).not.toMatch(/edited files/i);
		}
		expect(actionSummary([{ ...action, result: { ...result("a"), details: { path: "a.ts" } } }])).toBe("Edited files");
	});
	it("groups mixed work without swallowing the text or changing block positions", () => {
		const tools: UiMessage = { id: "t", role: "assistant", content: [
			{ type: "thinking", thinking: "check" }, { type: "toolCall", id: "read", name: "read" },
			{ type: "toolCall", id: "edit", name: "edit" },
		] };
		const reply: UiMessage = { id: "r", role: "assistant", content: [{ type: "thinking", thinking: "done" }, { type: "text", text: "Found it." }] };
		const model = buildTranscript([call("a"), result("a"), tools,
			{ ...result("read"), toolCallId: "read" },
			{ ...result("edit"), toolCallId: "edit", details: { path: "a.ts" } }, reply]);
		expect(model.owners.get("t")).toBe("a");
		expect(model.toolOwners.get("tool:t:edit")).toBe("a");
		const group = work(model, "a");
		expect(group.actions.map(a => a.block.type)).toEqual(["toolCall", "thinking", "toolCall", "toolCall", "thinking"]);
		expect(actionSummary(group.actions)).toBe("Ran commands, explored files, edited files");
		expect(model.parts.get("r")).toEqual([{ kind: "body", block: reply.content[1], index: 1 }]);
		expect(model.owners.has("r")).toBe(false);
	});
	it("keeps bash_task controls in the same execution list", () => {
		const task: UiMessage = { id: "t", role: "assistant", content: [{ type: "toolCall", id: "tool-t", name: "bash_task", argumentsText: '{"action":"list"}' }] };
		const model = buildTranscript([call("a"), result("a"), task, result("t"), call("b")]);
		expect(model.owners.get("t")).toBe("a");
		expect(model.owners.get("b")).toBe("a");
		expect(work(model, "a").actions.map(a => a.source.id)).toEqual(["a", "t", "b"]);
	});
	it("keeps the keys of a live thought and its enclosing group when the stream settles", () => {
		const messages = [call("a"), result("a")];
		const settled = buildTranscript(messages);
		const stream: UiMessage = { id: "s", role: "assistant", content: [{ type: "thinking", thinking: "…" }] };
		const live = streamTranscript(settled, stream);
		const final = buildTranscript([...messages, stream]);
		expect(live.owners.get("s")).toBe("a");
		expect(work(live, "a").actions.map(a => a.key)).toEqual(work(final, "a").actions.map(a => a.key));
		expect(work(settled, "a").actions).toHaveLength(1);
		expect(settled.owners.has("s")).toBe(false);
		expect(streamTranscript(settled, null)).toBe(settled);
	});
	it("isolates failed calls, including just one failed file in a patch", () => {
		for (const error of [{ isError: true }, { details: { perFileResults: [{ isError: true }] } }]) {
			const model = buildTranscript([call("a"), call("f"), { ...result("f"), ...error }, call("b")]);
			expect(model.owners.size).toBe(0);
			expect(work(model, "f").actions[0].result).toMatchObject(error);
		}
	});
	it("groups repeated failures without swallowing a separate action or crossing a user message", () => {
		const failed = (id: string): UiMessage[] => [call(id), { ...result(id), isError: true }];
		const user: UiMessage = { id: "separator", role: "user", content: [] };
		const model = buildTranscript([...failed("first"), ...failed("next"), call("ok"), result("ok"), ...failed("third"), user, ...failed("last")]);
		expect(work(model, "first").actions.map(a => a.source.id)).toEqual(["first", "next"]);
		expect(model.owners.get("next")).toBe("first");
		for (const id of ["ok", "third", "last"]) expect(work(model, id).actions).toHaveLength(1);
	});
	it("retains a turn's last committed task snapshot after a later clear", () => {
		const todos = [{ phase: "build", text: "Run checks", status: "completed" as const }];
		const model = buildTranscript([
			{ id: "user1", role: "user", content: [] }, call("a"), { ...result("a"), todos },
			{ id: "user2", role: "user", content: [] }, call("b"), { ...result("b"), todos: [] },
		]);
		expect(model.turns.get("a")?.todos).toEqual(todos);
		expect(model.current.todos).toEqual([]);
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
	expect(compactCommandLabel(command)).toMatch(/progress\.json$/);
	expect(compactCommandLabel(command.replace("progress.json", "ARCHITECTURE.md"))).toMatch(/ARCHITECTURE\.md$/);
	for (const literal of ["echo 'text 2>/dev/null'", 'echo "text 2>/dev/null"', 'echo "unterminated 2>/dev/null', "echo x && cat f 2>/dev/null"]) expect(compactCommandLabel(literal)).toBe(literal);
	expect(durationText(0)).toBe("0ms");
	expect(durationText(99)).toBe("99ms");
	expect(durationText(100)).toBe("100ms");
});

it("formats long thinking as minutes", async () => {
	const { elapsedLabel } = await import("../../web/src/bash-presentation.js");
	expect([elapsedLabel(3), elapsedLabel(59.6), elapsedLabel(77), elapsedLabel(3725)]).toEqual(["3s", "1m 0s", "1m 17s", "1h 2m"]);
});

it("does not absorb a length-limited thinking reply into a successful tool group", () => {
	const limited: UiMessage = { id: "limited", role: "assistant", stopReason: "length", content: [{ type: "thinking", thinking: "Budget exhausted" }] };
	const groups = buildTranscript([call("a"), result("a"), limited]);
	expect(groups.owners.has("limited")).toBe(false);
	expect(groups.tail).toBeUndefined();
});

describe("knowledge groups", () => {
	const knowledge = (id: string): UiMessage => ({ id, role: "assistant", content: [{ type: "toolCall", id: `tool-${id}`, name: "source_read", argumentsText: "{}" }] });
	it("keeps consecutive knowledge calls together across results and streaming", () => {
		const history = [knowledge("a"), result("a")];
		const groups = streamTranscript(buildTranscript(history), knowledge("b"));
		expect(groups.owners.get("b")).toBe("a");
		expect(work(groups, "a").actions[1].source.id).toBe("b");
		expect(work(groups, "a").actions).toHaveLength(2);
	});
	it("does not cross prose, user, thinking or other tools", () => {
		for (const boundary of [call("shell"), { id: "text", role: "assistant", content: [{ type: "text", text: "answer" }] }, { id: "user", role: "user", content: [] }, { id: "thought", role: "assistant", content: [{ type: "thinking", thinking: "next" }] }] as UiMessage[]) {
			expect(buildTranscript([knowledge("a"), boundary, knowledge("b")]).owners.has("b")).toBe(false);
		}
		expect(buildTranscript([call("a"), knowledge("b")]).owners.has("b")).toBe(false);
	});
});
