import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fixture, call, tool, ok } from "./lib/pi-session-fixture.mjs";
const { createCodemodeExtension } = await import("@earendil-works/pi-coding-agent");
const { PlanExtension } = await import("../dist/server/pi/extensions/plan.js");
const { fromPlanBranch, submitPlan, updateReview } = await import("../dist/server/pi/extensions/plan-state.js");
const { Questions } = await import("../dist/server/pi/extensions/questions.js");

test("production plan extension enforces the six tools and independently rejects activated tools", async t => {
	const { cwd, http, open } = await fixture(t);
	const plan = new PlanExtension("runtime", () => {});
	let force = false, ran = false;
	const dangerous = ["powershell", "mcp__fixture__mutate", "remote_exec", "embedded_browser", "desktop_click", "task"];
	const required = ["read", "grep", "find", "ls", "ask", "submit_plan"].sort();
	const { session } = await open({ factories: [createCodemodeExtension({ mode: "on" }), { name: "harness-plan", factory: plan.factory }, pi => {
		for (const name of dangerous) pi.registerTool(tool(name, async () => { ran = true; return ok("unexpected"); }));
		pi.on("before_agent_start", () => { if (force) pi.setActiveTools([...dangerous, "bash", "write", "codemode"]); });
	}] });
	const normal = session.getActiveToolNames().sort();
	assert(normal.includes("ask") && !normal.includes("submit_plan"));
	await session.prompt("/plan");
	assert.deepEqual(session.getActiveToolNames().sort(), required);
	http.reply = (_, n) => n === 1 ? { calls: [call("submit_plan", { text: "# Validate\nRead the report." })] } : "waiting";
	await session.prompt("Inspect");
	assert.deepEqual(http.requests[0].tools.map(t => t.function.name).sort(), required);
	const review = plan.view().review;
	assert.equal(review.title, "Validate");
	assert.equal(fromPlanBranch(session.sessionManager.getBranch()).draft.text, review.text);
	plan.edit({ kind: "review", action: "cancel", reviewId: review.id, revision: review.revision });
	await session.prompt("/plan-review");
	assert.equal(plan.view().review.id, review.id);
	assert.throws(() => plan.edit({ kind: "review", action: "cancel", reviewId: review.id, revision: review.revision }));
	plan.edit({ kind: "review", action: "cancel", reviewId: review.id, revision: plan.view().review.revision });
	force = true;
	const bad = [call("bash", { command: "echo unsafe" }), call("write", { path: "unexpected", content: "bad" }),
		call("codemode", { code: "return 1" }), ...dangerous.map(name => call(name))];
	http.reply = (_, n) => n === 3 ? { calls: bad } : "done";
	await session.prompt("Try to escape");
	for (const { id } of bad) {
		const result = session.messages.find(m => m.role === "toolResult" && m.toolCallId === id);
		assert(result?.isError, id);
		assert.match(result.content[0].text, /blocked in read-only plan mode/, id);
	}
	assert.equal(ran, false);
	assert(http.requests.slice(2).every(request => (request.tools ?? []).every(tool => required.includes(tool.function.name))),
		"A late extension must not expose extra tools to the provider");
	assert(!existsSync(join(cwd, "unexpected")));
	force = false;
	await session.prompt("/plan");
	assert.deepEqual(session.getActiveToolNames().sort(), normal);
});

test("comments require exact source offsets and a current revision", () => {
	const initial = submitPlan({ mode: "planning" }, "ABC ABC");
	const op = { kind: "review", reviewId: initial.draft.id, revision: 1, action: "comment", at: 4, quote: "ABC", text: "Why?" };
	assert.throws(() => updateReview(initial, { ...op, at: 1 }));
	const { state } = updateReview(initial, op);
	assert.equal(state.draft.comments[0].at, 4);
	assert.throws(() => updateReview(state, op));
	assert.throws(() => updateReview(state, { ...op, action: "edit", revision: 2, text: "different" }));
	const { prompt } = updateReview(state, { ...op, action: "refine", revision: 2, text: "Verify" });
	assert.match(prompt, /Why\?/);
	assert.match(prompt, /Verify/);
});

test("answers, multi-select, notes, custom entry and cancellation are local to a live question", async () => {
	const input = [{ question: "What?", options: ["A", "B"], multi: true }, { question: "Why?" }];
	const form = new Questions(input, () => {});
	const act = (cmd, value) => form.act(form.panel().revision, form.form.id + "/" + cmd, value);
	assert.throws(() => act("submit"));
	assert.throws(() => form.act(1, "another/submit"));
	act("option:0"); act("option:1");
	assert.throws(() => form.act(1, form.form.id + "/option:1"));
	act("note"); act("input", "important"); act("save");
	act("step:1"); act("input", "because"); act("submit");
	const result = JSON.parse(await form.wait());
	assert.deepEqual(result[0].choices, [{ answer: "A" }, { answer: "B", note: "important" }]);
	assert.equal(result[1].choices[0].answer, "because");
	const other = new Questions(input, () => {});
	assert.match(await other.wait(AbortSignal.abort()), /cancelled/);
	assert.throws(() => other.act(1, other.form.id + "/submit"));
});
