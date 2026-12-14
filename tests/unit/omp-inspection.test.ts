import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { savedChildTranscript } from "../../server/omp/child-history.js";
import { describe, expect, it } from "vitest";
import { initialActivity, activityEvent } from "../../server/omp/activity.js";
import { childTranscript, eventFilter, sideHistory } from "../../server/omp/inspection.js";

describe("ordinary OMP conversation inspection", () => {
	it("forwards all events by default and never filters required session state", () => {
		expect(eventFilter([])).toBeNull();
		const events = eventFilter(["turn_start", "tool_execution_update"])!;
		expect(events).not.toContain("turn_start");
		expect(events).not.toContain("tool_execution_update");
		for (const required of ["message_update", "agent_start", "agent_end", "queue_update", "goal_updated", "tool_execution_end"]) expect(events).toContain(required);
		for (const bad of ["other", null, [1], ["message_end"], ["session_settled"], ["agent_start"]]) expect(() => eventFilter(bad)).toThrow();
	});

	it("keeps nested child events separate from the parent and omits raw native fields", () => {
		const a = initialActivity();
		const send = (event: object) => activityEvent(a, "subagent_event", { payload: { id: "child", event, sessionFile: "private" } });
		send({ type: "goal_updated", goal: { objective: "child only" } });
		send({ type: "tool_execution_start", toolName: "read", args: { path: "private" } });
		send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "one" } });
		send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: " two" } });
		expect(a.goal).toBeNull();
		expect(a.agentEvents?.at(-1)).toMatchObject({ id: "child", name: "message_update", detail: "one two" });
		expect(a.agentEvents?.[1]).toMatchObject({ name: "tool_execution_start", detail: "read" });
		expect(JSON.stringify(a)).not.toContain("private");
		for (let n = 0; n < 100; n++) send({ type: "turn_start" });
		expect(a.agentEvents?.length).toBeLessThanOrEqual(64);
	});

	it("paginates the complete projected transcript without cutting long text, thinking or arguments", () => {
		const body = "界".repeat(220001);
		const assistant = { role: "assistant", timestamp: 1, content: [{ type: "thinking", thinking: body }, { type: "toolCall", id: "a", name: "edit", arguments: { text: body } }] };
		const raw = [assistant, ...Array.from({ length: 51 }, (_, i) => ({ role: "user", content: String(i), timestamp: 2 })), { role: "toolResult", content: body, timestamp: 3 }];
		const newest = childTranscript(raw);
		const older = childTranscript(raw, newest.before);
		expect(newest.before).toBeGreaterThan(0);
		expect(older.before).toBeUndefined();
		const all = [...older.messages, ...newest.messages];
		expect(new Set(all.map(m => m.id)).size).toBe(raw.length);
		expect(all[0].content[0]).toMatchObject({ thinking: body });
		expect(all[0].content[1]).toMatchObject({ argumentsText: JSON.stringify({ text: body }) });
		expect(all.at(-1)?.content[0]).toMatchObject({ text: body });
		expect(() => childTranscript(raw, -1)).toThrow();
		expect(() => childTranscript(raw, 99)).toThrow();
	});

	it("restores only the native task's own child messages with absolute pagination", async () => {
		const root = await mkdtemp(join(tmpdir(), "omp-child-"));
		const parent = join(root, "parent.jsonl"), directory = join(root, "parent");
		try {
			await mkdir(directory);
			await writeFile(parent, "{}\n");
			const agent = { id: "Scout", status: "completed", name: "scout", task: "Review", parentToolCallId: "call" };
			const messages = Array.from({ length: 52 }, (_, index) => ({ role: "assistant", timestamp: index, content: [
				{ type: "thinking", thinking: "Work", thinkingSignature: "private" }, { type: "text", text: String(index) },
			] }));
			const save = (owner: string) => writeFile(join(directory, "Scout.jsonl"), [
				{ type: "title", title: "private" }, { type: "session", parentSession: owner, forkTrigger: "task" },
				{ type: "session_init", systemPrompt: "private", parentToolCallId: "call" },
				...messages.map(message => ({ type: "message", message })),
			].map(row => JSON.stringify(row)).join("\n") + "\n");
			await save(parent);
			const newest = await savedChildTranscript(root, parent, agent);
			expect(newest).toEqual(childTranscript(messages));
			expect(newest?.before).toBe(2);
			const older = await savedChildTranscript(root, parent, agent, newest?.before);
			expect(older).toEqual(childTranscript(messages, 2));
			expect(JSON.stringify([older, newest])).not.toContain("private");
			expect(await savedChildTranscript(root, parent, { ...agent, parentToolCallId: "other" })).toBeUndefined();
			expect(await savedChildTranscript(root, parent, agent, 53)).toBeUndefined();
			await save(join(root, "different.jsonl"));
			expect(await savedChildTranscript(root, parent, agent)).toBeUndefined();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("keeps each side turn and the correct running answer, including topics beyond the preview", () => {
		const a = initialActivity(), answer = "a".repeat(20000);
		const follow = { question: "later", answer: "yes", status: "running" };
		const record = { id: "old", question: "first", answer, status: "complete", followUps: [follow] };
		activityEvent(a, "btw_record", { record });
		activityEvent(a, "btw_delta", { recordId: "old", delta: "!" });
		expect(a.questions[0]).toMatchObject({ id: "old", status: "running", question: "later", answer: "yes!", turnCount: 2 });
		const records = [...Array.from({ length: 22 }, (_, i) => ({ ...follow, id: String(i) })), record];
		const first = sideHistory(records);
		expect(first.before).toBeDefined();
		const next = sideHistory(records, first.before);
		expect([...first.records, ...next.records].map(r => r.id)).toEqual(records.map(r => r.id));
		expect(next.records.at(-1)?.turns).toMatchObject([{ question: "first", answer }, follow]);
		expect(() => sideHistory(records, "stale")).toThrow();
	});
});
