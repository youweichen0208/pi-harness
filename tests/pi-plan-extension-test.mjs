import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fixture, call, tool, ok } from "./lib/pi-session-fixture.mjs";
const { createCodemodeExtension, SessionManager } = await import("@earendil-works/pi-coding-agent");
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

test("exiting plan mode after reopening a persisted planning session restores write and bash tools", async t => {
	const { http, open, sessions } = await fixture(t);
	const plan1 = new PlanExtension("runtime-1", () => {});
	const first = await open({ factories: [{ name: "harness-plan", factory: plan1.factory }] });
	const normal = first.session.getActiveToolNames().sort();
	assert(normal.includes("bash") && normal.includes("write") && normal.includes("edit"));
	await first.session.prompt("/plan");
	http.reply = () => "planned";
	await first.session.prompt("Inspect codebase");
	const sessionFile = first.session.sessionFile;
	await first.dispose();

	const plan2 = new PlanExtension("runtime-2", () => {});
	const second = await open({
		sessionManager: SessionManager.open(sessionFile, sessions),
		factories: [{ name: "harness-plan", factory: plan2.factory }],
	});
	assert.equal(plan2.planning, true);
	await second.session.prompt("/plan");
	assert.equal(plan2.planning, false);
	const restored = second.session.getActiveToolNames().sort();
	assert(restored.includes("bash") && restored.includes("write") && restored.includes("edit"),
		`Expected write/bash tools after restart+exit, got: ${restored.join(", ")}`);
	assert.deepEqual(restored, normal);
});

test("questions accept direct draft values on submit, step and note save", async () => {
	const input = [{ question: "First?" }, { question: "Second?", options: ["X", "Y"] }];
	const form = new Questions(input, () => {});
	const act = (cmd, value) => form.act(form.panel().revision, form.form.id + "/" + cmd, value);
	act("step:1", "from step zero");
	act("option:0");
	act("note");
	act("save", "inline note");
	act("submit");
	const result = JSON.parse(await form.wait());
	assert.deepEqual(result[0].choices, [{ answer: "from step zero" }]);
	assert.deepEqual(result[1].choices, [{ answer: "X", note: "inline note" }]);

	const single = new Questions([{ question: "One shot?" }], () => {});
	single.act(single.panel().revision, single.form.id + "/submit", "direct answer");
	assert.deepEqual(JSON.parse(await single.wait())[0].choices, [{ answer: "direct answer" }]);
});

test("parallel ask tool calls serialize instead of colliding", async t => {
	const { http, open } = await fixture(t);
	const answered = [];
	const plan = new PlanExtension("runtime-parallel-ask", () => {
		const panel = plan.view()?.panel;
		if (!panel || answered.includes(panel.form.id)) return;
		answered.push(panel.form.id);
		const reply = answered.length === 1 ? "first answer" : "second answer";
		queueMicrotask(() => {
			try { plan.answer({ kind: "control", revision: panel.revision, id: panel.form.id + "/submit", value: reply }); }
			catch { plan.cancel(); }
		});
	});
	const { session } = await open({ factories: [{ name: "harness-plan", factory: plan.factory }] });
	http.reply = (_, n) => n === 1 ? {
		calls: [
			{ name: "ask", id: "ask_1", input: { questions: [{ question: "Q1" }] } },
			{ name: "ask", id: "ask_2", input: { questions: [{ question: "Q2" }] } },
		],
	} : "all answered";
	await session.prompt("Ask two things at once");
	const results = session.messages.filter(m => m.role === "toolResult" && m.toolName === "ask");
	assert.equal(results.length, 2);
	assert(results.every(r => !r.isError), `Unexpected ask error: ${JSON.stringify(results)}`);
	assert(JSON.stringify(results[0]).includes("first answer"));
	assert(JSON.stringify(results[1]).includes("second answer"));
});

test("normal read-only session is never widened to write or bash tools on reopen", async t => {
	const { http, open, sessions } = await fixture(t);
	const plan1 = new PlanExtension("ro-1", () => {});
	const first = await open({
		factories: [{ name: "harness-plan", factory: plan1.factory }],
	});
	// Intentionally restrict a normal-mode session to a strict read-only subset of planTools.
	first.session.setActiveToolsByName(["read", "grep", "ls", "ask"]);
	http.reply = () => "readonly ok";
	await first.session.prompt("Inspect only");
	const sessionFile = first.session.sessionFile;
	await first.dispose();

	const plan2 = new PlanExtension("ro-2", () => {});
	const second = await open({
		sessionManager: SessionManager.open(sessionFile, sessions),
		factories: [{ name: "harness-plan", factory: plan2.factory }],
	});
	const active = second.session.getActiveToolNames().sort();
	// The SDK activates extension tools a transcript never mentioned, such as the propose-only request_plan_mode.
	const restricted = ["ask", "grep", "ls", "read", "request_plan_mode"];
	assert.deepEqual(active, restricted,
		`Read-only normal session must not be widened, got: ${active.join(", ")}`);
	// Entering and exiting plan mode must preserve the restricted normal set too.
	await second.session.prompt("/plan");
	await second.session.prompt("/plan");
	assert.deepEqual(second.session.getActiveToolNames().sort(), restricted);
});

const proposal = { enter: "Enter Plan mode", decline: "Continue without a plan" };
const click = (plan, command, value) => {
	const { panel } = plan.view();
	plan.answer({ kind: "control", revision: panel.revision, id: panel.form.id + "/" + command, value });
};
// The user answers every newly opened card exactly once, as a real click would.
function answering(decide, ...rest) {
	const seen = new Set(), cards = [];
	const plan = new PlanExtension("runtime-proposal", () => {
		const panel = plan.view()?.panel;
		if (!panel || seen.has(panel.form.id)) return;
		seen.add(panel.form.id);
		cards.push(panel.form);
		queueMicrotask(() => decide(plan));
	}, ...rest);
	return { plan, cards };
}
const proposalCall = reason => call("request_plan_mode", { reason });
const resultOf = (session, name) => session.messages.findLast(m => m.role === "toolResult" && m.toolName === name);
const names = request => request.tools.map(t => t.function.name).sort();

test("single-choice questions submit on one click only when the host asks for it", async () => {
	const input = [{ question: "Go?", options: ["Yes", "No"] }];
	const act = (form, cmd, value) => form.act(form.panel().revision, form.form.id + "/" + cmd, value);
	const pending = form => Promise.race([form.wait().then(() => false), new Promise(done => setTimeout(done, 30, true))]);

	const instant = new Questions(input, () => {}, { immediate: true });
	act(instant, "option:1");
	assert.equal(await pending(instant), false, "one click completes a single-choice question");
	assert.deepEqual(JSON.parse(await instant.wait())[0].choices, [{ answer: "No" }]);
	assert.throws(() => act(instant, "option:0"), /Expired/);

	const typed = new Questions(input, () => {}, { immediate: true });
	act(typed, "option:2");
	assert(await pending(typed), "Other… still needs its text and an explicit submit");
	act(typed, "input", "later");
	assert(await pending(typed));
	act(typed, "submit");
	assert.deepEqual(JSON.parse(await typed.wait())[0].choices, [{ answer: "later" }]);

	const multi = new Questions([{ question: "Which?", options: ["A", "B"], multi: true }], () => {}, { immediate: true });
	act(multi, "option:0");
	assert(await pending(multi), "multi-select keeps the explicit submit step");
	const several = new Questions([...input, { question: "Why?", options: ["Because"] }], () => {}, { immediate: true });
	act(several, "option:0");
	assert(await pending(several), "a multi-question form keeps the explicit submit step");
	const plain = new Questions(input, () => {});
	act(plain, "option:0");
	assert(await pending(plain), "forms stay explicit unless the host opts in");
});

test("a model proposal enters read-only plan mode only after the user's one click", async t => {
	const { http, open } = await fixture(t);
	const reason = "This touches the protocol and both clients.";
	const { plan, cards } = answering(plan => click(plan, "option:0"));
	const { session } = await open({ factories: [{ name: "harness-plan", factory: plan.factory }] });
	const normal = session.getActiveToolNames().sort();
	assert(normal.includes("request_plan_mode") && normal.includes("bash"));
	http.reply = (_, n) => n === 1 ? { calls: [proposalCall(reason)] }
		: n === 2 ? { calls: [call("submit_plan", { title: "Proposed", text: "# Proposed\nRead the protocol." })] } : "waiting";
	await session.prompt("Redesign the wire protocol");

	assert.equal(cards.length, 1);
	assert.equal(cards[0].questions.length, 1);
	assert.equal(cards[0].questions[0].context, reason);
	assert.deepEqual(cards[0].questions[0].options, [proposal.enter, proposal.decline]);
	assert.equal(cards[0].questions[0].multi, undefined);
	assert.match(resultOf(session, "request_plan_mode").content[0].text, /Plan mode is now active/);
	assert.equal(plan.planning, true);
	assert.deepEqual(session.getActiveToolNames().sort(), ["ask", "find", "grep", "ls", "read", "submit_plan"]);
	assert(names(http.requests[0]).includes("request_plan_mode") && names(http.requests[0]).includes("bash"));
	assert.deepEqual(names(http.requests[1]), ["ask", "find", "grep", "ls", "read", "submit_plan"]);
	assert.equal(plan.view().review.title, "Proposed");
	assert.equal(fromPlanBranch(session.sessionManager.getBranch()).mode, "review");

	plan.edit({ kind: "review", action: "cancel", reviewId: plan.view().review.id, revision: plan.view().review.revision });
	await session.prompt("/plan");
	assert.equal(plan.planning, false);
	assert.deepEqual(session.getActiveToolNames().sort(), normal);
});

test("declining, dismissing or typing an answer keeps normal tools and ends further proposals", async t => {
	const choices = [
		{ name: "decline", decide: plan => click(plan, "option:1"), text: /declined Plan mode/ },
		{ name: "typed", decide: plan => { click(plan, "option:2"); click(plan, "input", "not for this one"); click(plan, "submit"); }, text: /declined Plan mode.*not for this one/ },
		{ name: "dismissed", decide: plan => click(plan, "cancel"), text: /dismissed/ },
	];
	for (const { name, decide, text } of choices) {
		const { http, open } = await fixture(t);
		const { plan, cards } = answering(decide);
		const { session } = await open({ factories: [{ name: "harness-plan", factory: plan.factory }] });
		const normal = session.getActiveToolNames().sort();
		http.reply = (_, n) => n === 1 ? { calls: [proposalCall("Large change")] } : n === 3 ? { calls: [proposalCall("Again")] } : "continuing";
		await session.prompt("Refactor " + name);
		assert.match(resultOf(session, "request_plan_mode").content[0].text, text, name);
		assert.equal(plan.planning, false, name);
		assert.deepEqual(session.getActiveToolNames().sort(), normal, name);
		assert.deepEqual(names(http.requests[1]), names(http.requests[0]), name);
		await session.prompt("Refactor " + name + " again");
		assert.equal(cards.length, 1, name + " asked only once");
		assert.match(resultOf(session, "request_plan_mode").content[0].text, /already declined/, name);
		assert.equal(plan.planning, false, name);
	}
});

test("stopping the run closes an open proposal without entering plan mode or counting as a refusal", async t => {
	const { http, open } = await fixture(t);
	const shown = Promise.withResolvers();
	let declineNext = false;
	const seen = new Set();
	const plan = new PlanExtension("runtime-stop", () => {
		const panel = plan.view()?.panel;
		if (!panel || seen.has(panel.form.id)) return;
		seen.add(panel.form.id);
		if (!declineNext) shown.resolve();
		else queueMicrotask(() => click(plan, "option:1"));
	});
	const { session } = await open({ factories: [{ name: "harness-plan", factory: plan.factory }] });
	http.reply = (_, n) => n === 1 ? { calls: [proposalCall("Large change")] } : "stopped";
	const run = session.prompt("Refactor");
	await Promise.race([shown.promise, run.then(() => { throw Error("the run ended before the proposal card opened"); })]);
	await session.abort();
	await run;
	assert.equal(plan.planning, false);
	assert.equal(plan.asking, false);
	assert.equal(plan.view()?.panel, undefined);
	assert.match(resultOf(session, "request_plan_mode").content[0].text, /aborted/);

	// Reusing the SAME PlanExtension instance must still open a proposal after an abort,
	// and only an explicit decline should silence subsequent proposals.
	declineNext = true;
	const base = http.requests.length;
	http.reply = (_, n) => n === base + 1 || n === base + 3 ? { calls: [proposalCall("Large change again")] } : "ok";
	await session.prompt("Refactor again");
	assert.equal(seen.size, 2, "an aborted proposal must not count as a refusal on the same instance");
	assert.match(resultOf(session, "request_plan_mode").content[0].text, /declined Plan mode/);
	await session.prompt("Refactor a third time");
	assert.equal(seen.size, 2, "an explicit decline silences further proposals");
	assert.match(resultOf(session, "request_plan_mode").content[0].text, /already declined/);
});

test("calls after an accepted proposal in the same message are blocked while earlier calls ran", async t => {
	for (const accept of [true, false]) {
		const { cwd, http, open } = await fixture(t);
		const { plan } = answering(plan => click(plan, accept ? "option:0" : "option:1"));
		const { session } = await open({ factories: [{ name: "harness-plan", factory: plan.factory }] });
		const write = id => ({ name: "write", id, input: { path: id, content: id } });
		http.reply = (_, n) => n === 1 ? { calls: [write("before"), proposalCall("Large change"), write("after")] } : "done";
		await session.prompt("Write then plan");
		const after = session.messages.find(m => m.role === "toolResult" && m.toolCallId === "after");
		assert(existsSync(join(cwd, "before")), "the call before the proposal ran in normal mode");
		assert.equal(existsSync(join(cwd, "after")), !accept);
		assert.equal(!!after.isError, accept);
		if (accept) assert.match(after.content[0].text, /blocked in read-only plan mode/);
	}
});

test("terminal answers must be exactly one accept choice and background work blocks the proposal", async t => {
	const reply = choices => JSON.stringify([{ question: "Enter read-only Plan mode?", choices }]);
	const cases = [
		{ name: "accept", raw: reply([{ answer: proposal.enter }]), planning: true },
		{ name: "decline", raw: reply([{ answer: proposal.decline }]), planning: false },
		{ name: "note cannot accept", raw: reply([{ answer: proposal.decline, note: proposal.enter }]), planning: false },
		{ name: "both choices", raw: reply([{ answer: proposal.enter }, { answer: proposal.decline }]), planning: false },
		{ name: "free text", raw: reply([{ answer: proposal.enter + " now" }]), planning: false },
		{ name: "bare text", raw: proposal.enter, planning: false },
		{ name: "cancelled", raw: "The user cancelled these questions.", planning: false },
		{ name: "empty", raw: reply([]), planning: false },
	];
	for (const { name, raw, planning } of cases) {
		const { http, open } = await fixture(t);
		let asked;
		const plan = new PlanExtension("runtime-native", () => {}, async questions => { asked = questions; return raw; });
		const { session } = await open({ factories: [{ name: "harness-plan", factory: plan.factory }] });
		http.reply = (_, n) => n === 1 ? { calls: [proposalCall("Large change")] } : "continuing";
		await session.prompt("Refactor " + name);
		assert.equal(plan.planning, planning, name);
		assert.deepEqual(asked.map(q => q.options), [[proposal.enter, proposal.decline]], name);
		assert.equal(asked[0].context, "Large change", name);
	}
	const { http, open } = await fixture(t);
	let asked = false;
	const busy = new PlanExtension("runtime-busy", () => { if (busy.view()?.panel) asked = true; }, async () => { asked = true; return ""; }, undefined, () => false);
	const { session } = await open({ factories: [{ name: "harness-plan", factory: busy.factory }] });
	http.reply = (_, n) => n === 1 ? { calls: [proposalCall("Large change")] } : "continuing";
	await session.prompt("Refactor while a command runs");
	assert.equal(asked, false);
	assert.equal(busy.planning, false);
	assert.match(resultOf(session, "request_plan_mode").content[0].text, /cannot start/);
	assert(!resultOf(session, "request_plan_mode").isError);
});
