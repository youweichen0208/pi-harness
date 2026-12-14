import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { offlineCase } from "./lib/omp-suite.mjs";
import { textOf } from "./lib/omp-workbench.mjs";
import { settings, planFixture, interaction, reviewAction } from "./lib/omp-interactive.mjs";

await offlineCase("native-plan-review", async c => {
	c.reply = planFixture;
	const w = await c.start({ settings });
	const original = w.id;
	const review = () => w.state.omp.interactive?.review;
	await w.submit("/plan Design a test fixture");
	const draft = await w.wait(() => review()?.text.includes("First draft") && review(), "first plan", 15000);
	const planningFile = w.state.sessionFile;
	assert(w.messages.some(m => m.toolName === "write" && m.details?.path === "local://fixture-plan.md"));
	assert(w.state.omp.interactive.modes.plan);
	assert.equal(w.id, original);
	const generation = w.state.omp.interactive.generation;
	w.send({ type: "new_chat" });
	await w.wait(() => w.id !== original && w.state.omp.ready, "another conversation");
	const attempt = randomUUID();
	const wrongChat = await w.request({ type: "omp_interaction", requestId: attempt, conversationId: original,
		generation, action: reviewAction(draft, "execute") }, e => e.type === "omp_interaction_result" && e.requestId === attempt);
	assert.equal(wrongChat.ok, false);
	w.send({ type: "switch_session", path: original });
	await w.wait(() => w.id === original && review()?.id === draft.id, "same pending review");
	assert.equal(w.state.omp.interactive.generation, generation);
	const preview = name => {
		const requestId = randomUUID();
		return w.request({ type: "omp_session_preview", conversationId: w.id, requestId, kind: "local", name },
			e => e.type === "omp_session_preview_result" && e.requestId === requestId);
	};
	assert((await preview()).files.includes("fixture-plan.md"));
	assert((await preview("local://fixture-plan.md")).text.includes("First draft"));
	assert((await preview("../fixture-plan.md")).unavailable);
	const quote = "First draft";
	await interaction(w, reviewAction(draft, "comment", { text: "ensure-tests", at: draft.text.indexOf(quote), quote }));
	await w.wait(() => review()?.comments.length === 1, "inline comment", 5000);
	await interaction(w, reviewAction(draft, "execute"), false);
	await interaction(w, reviewAction(review(), "refine"));
	const second = await w.wait(() => review()?.text.includes("Include regression tests") && review(), "revision", 12000);
	assert.notEqual(second.id, draft.id);
	assert(!w.messages.some(m => textOf(m).includes("execution-complete")));
	const other = await c.connect();
	await other.ready();
	await other.wait(() => other.state.omp.interactive?.review?.id === second.id, "review in another window");
	const decisions = await Promise.all([w, other].map(client => {
		const requestId = randomUUID();
		return client.request({ type: "omp_interaction", requestId, conversationId: original, generation,
			action: reviewAction(second, "execute") }, e => e.type === "omp_interaction_result" && e.requestId === requestId);
	}));
	assert.equal(decisions.filter(result => result.ok).length, 1, "accept simultaneous approval in just one window");
	await interaction(w, reviewAction(second, "execute"), false);
	await w.wait(() => !w.state.omp.interactive && w.messages.some(m => textOf(m).includes("execution-complete")), "approve and rebind", 18000);
	await other.wait(() => !other.state.omp.interactive && other.state.sessionFile === w.state.sessionFile, "shared execution context");
	for (const client of [w, other]) assert.equal(client.messages.filter(m => textOf(m) === "execution-complete").length, 1);
	assert.equal(w.id, original);
	assert(w.messages.some(m => textOf(m).includes("Design a test fixture")), "preserve the planning transcript");
	const restored = await c.restart();
	assert.equal(restored.id, original);
	assert(restored.messages.some(m => m.archived && !m.entryId && textOf(m).includes("Design a test fixture")), "read-only planning history after restart");
	assert(restored.messages.some(m => m.archived && m.toolName === "write" && m.details?.path === "local://fixture-plan.md"));
	assert(restored.messages.some(m => textOf(m).includes("execution-complete")), "execution after restart");
	const executionFile = restored.state.sessionFile;
	assert.notEqual(planningFile, executionFile, "fresh approval rotates the native transcript");
	const reqId = randomUUID();
	const tree = await restored.request({ type: "tree_get", conversationId: original, reqId, filter: "all" },
		e => e.type === "tree" && e.reqId === reqId);
	const node = tree.nodes.find(n => n.kind === "assistant" && n.onActivePath);
	assert(node);
	const forkId = randomUUID();
	const fork = await restored.request({ type: "session_fork", position: "at", entryId: node.id, conversationId: original, reqId: forkId },
		e => e.type === "tree_navigate_result" && e.reqId === forkId);
	assert.equal(fork.status, "ok", fork.error);
	assert.notEqual(restored.id, original);
	const forkFile = restored.state.sessionFile;
	assert.notEqual(forkFile, executionFile);
	assert(restored.messages.some(m => textOf(m).includes("execution-complete")));
	restored.send({ type: "delete_session", path: restored.id });
	await restored.wait(() => !existsSync(forkFile), "fork deleted independently");
	assert(existsSync(planningFile) && existsSync(executionFile));
	restored.send({ type: "delete_session", path: original });
	await restored.wait(() => !existsSync(planningFile) && !existsSync(executionFile), "delete the complete plan conversation");
});

await offlineCase("native-plan-persist", async c => {
	c.reply = () => "side-answer-only";
	let w = await c.start({ settings });
	const ui = () => w.state.omp.interactive;
	const plan = () => ui()?.review;
	await w.submit("/plan");
	await w.wait(() => ui()?.modes.plan, "enter Plan");
	assert.equal(c.requests.length, 0, "entering Plan mode is a local action");
	await w.submit("/btw side question");
	await w.wait(() => ui()?.status?.includes("side-answer-only"), "native side answer");
	c.reply = planFixture;
	assert(!w.messages.some(m => textOf(m).includes("side question")), "side question stays out of the main transcript");
	await w.submit("mock task");
	await w.wait(plan, "plan");
	const first = plan();
	const file = w.state.sessionFile;
	// A multi-packet edit must keep whole UTF-8 characters in both directions.
	const long = first.text + "\n\n" + "中文草稿🍀\n".repeat(5000) + "end";
	await interaction(w, reviewAction(first, "edit", { text: long }));
	await w.wait(() => plan()?.text === long, "multi-packet plan");
	await interaction(w, reviewAction(plan(), "edit", { text: first.text.replace("First draft", "Changed draft") }));
	await w.wait(() => plan()?.text.includes("Changed draft"), "edit response");
	await interaction(w, reviewAction(plan(), "save"));
	await interaction(w, reviewAction(plan(), "cancel"));
	await w.wait(() => !plan(), "close review");
	await w.submit("/plan-review");
	await w.wait(() => plan()?.text.includes("Changed draft"), "reopen review");
	const previous = ui().generation;
	const old = plan();
	w = await c.restart();
	await w.wait(() => plan()?.text.includes("Changed draft"), "restored review");
	assert.notEqual(ui().generation, previous);
	assert(!w.messages.some(m => textOf(m).includes("execution-complete")), "reopening must not approve");
	const requestId = randomUUID();
	const stale = await w.request({ type: "omp_interaction", requestId, conversationId: w.id, generation: previous,
		action: reviewAction(old, "execute") }, e => e.type === "omp_interaction_result" && e.requestId === requestId);
	assert.equal(stale.ok, false);
	await interaction(w, reviewAction(plan(), "keep"));
	await w.wait(() => !ui() && w.messages.some(m => textOf(m).includes("execution-complete")), "kept context");
	assert.equal(w.state.sessionFile, file);
});

await offlineCase("native-plan-compact", async c => {
	c.reply = planFixture;
	const w = await c.start({ settings });
	const ui = () => w.state.omp.interactive;
	await w.turn("baseline");
	await w.submit("/plan compact fixture");
	const plan = await w.wait(() => ui()?.review, "review");
	const before = w.state.sessionFile;
	await interaction(w, reviewAction(plan, "compact"));
	await w.wait(() => !ui() && w.messages.some(m => textOf(m).includes("execution-complete")), "compacted context");
	assert.equal(w.state.sessionFile, before);
});

await offlineCase("native-plan-stream", async c => {
	const first = Promise.withResolvers(), second = Promise.withResolvers();
	let step = 0;
	c.reply = body => {
		if (!body.tools?.length) return "Plan fixture";
		const prompt = JSON.stringify(body.messages.at(-1));
		if (prompt.includes("<title-request>") || prompt.includes("<composer-prediction>")) return "Plan fixture";
		if (step === 0 && prompt.includes("stream-one")) {
			step++;
			return { blocks: [{ text: "planning-one", hold: first.promise }, "unreachable"] };
		}
		if (step === 1 && prompt.includes("stream-two")) {
			step++;
			return { text: "planning-two", hold: second.promise };
		}
		return planFixture(body);
	};
	const w = await c.start({ settings });
	const streaming = text => w.wait(() => w.state.isStreaming &&
		w.events.some(e => e.type === "message_delta" && e.assistantMessageEvent.delta === text), text);
	try {
		await w.submit("/plan stream-one");
		await streaming("planning-one");
		w.send({ type: "abort" });
		await w.wait(() => !w.state.isStreaming && w.messages.some(m => m.stopReason === "aborted"), "interrupted turn settled");
		assert.equal(w.state.streamingMessage, null);
		assert.deepEqual(w.state.activeTools, []);
		assert.equal(w.state.omp.interactive.modes.plan, "active");
	} finally { first.resolve(); }
	try {
		await w.submit("stream-two");
		await streaming("planning-two");
		await w.submit("/queue ensure-tests");
		assert(!w.messages.some(m => textOf(m) === "ensure-tests"));
	} finally { second.resolve(); }
	await w.wait(() => w.state.omp.interactive?.review?.text.includes("Include regression tests"), "queued feedback in plan");
	assert.equal(w.messages.filter(m => m.role === "user" && textOf(m) === "ensure-tests").length, 1);
	assert(!w.messages.some(m => textOf(m).includes("unreachable")));
});

await offlineCase("native-plan-questions", async c => {
	let asked = false;
	c.reply = body => {
		if (!body.tools?.length) return "Other";
		if (asked) return planFixture(body);
		asked = true;
		return { name: "ask", input: { html: '<form><label>Pick a color <select name="color"><option>Green</option><option>Blue</option></select></label><label>Note <input name="proof"></label></form>' } };
	};
	const w = await c.start({ settings });
	const panel = () => w.state.omp.interactive?.panel;
	async function choose(find, value) {
		const { controls, revision } = panel();
		const control = controls.find(find);
		assert(control, "expected an active OMP control");
		const action = { kind: "control", revision, id: control.id, value };
		await interaction(w, action);
		await w.wait(() => panel()?.revision !== revision, "new panel revision");
		await interaction(w, action, false);
	}
	await w.submit("/plan first question");
	await w.wait(panel, "question");
	await choose(c => c.label === "Blue");
	if (!panel().controls.some(c => c.kind === "input")) await choose(c => c.label.startsWith("Note ·"));
	await choose(c => c.kind === "input", "test-proof");
	await choose(c => c.label === "Submit");
	await w.wait(() => w.state.omp.interactive?.review, "review after form");
	const answer = textOf(w.messages.find(m => m.role === "toolResult"));
	assert(answer.includes("test-proof") && answer.includes("Blue"));
});

await offlineCase("native-commands", async c => {
	const w = await c.start({ settings: { ...settings, goal: { enabled: true } } });
	const ui = () => w.state.omp.interactive;
	const panel = () => ui()?.panel;
	for (const mode of ["vibe","loop"]) {
		await w.submit("/" + mode);
		await w.wait(() => ui()?.modes[mode] === "active", mode + " entered");
		await w.submit("/" + mode);
		await w.wait(() => !ui()?.modes[mode], mode + " exited");
	}
	for (const [command, title, label] of [["pause","Paused","Resume"],["agents","Agents","Close"],["goal set","Goal objective","Cancel"],
		["status","Extension Control Center","Close"],["secrets list","Secrets","Close"]]) {
		await w.submit("/" + command);
		const { controls, revision } = await w.wait(() => panel()?.title === title && panel(), command);
		if (command === "goal set") {
			assert(controls.some(c => c.kind === "input"));
			assert(!controls.some(c => c.label === "Open in editor"));
		}
		const action = { kind: "control", revision, id: controls.find(c => c.label === label).id };
		await interaction(w, action);
		await w.wait(() => !panel(), "dismiss " + title);
		await interaction(w, action, false);
	}
	for (const [command, expected] of [["schedule list",/scheduled prompts/i],["skills installed",/registry skills/i],["collab list",/collab hosts/i]]) {
		await w.submit("/" + command);
		await w.wait(() => expected.test(ui()?.status), command);
	}
	await interaction(w, { kind: "return" });
	await w.wait(() => !ui(), "back to normal");
}, { noRequests: true });

const goalSettings = { ...settings, goal: { enabled: true } };
await offlineCase("native-goal-handoff", async c => {
	const w = await c.start({ settings: goalSettings });
	w.send({ type: "omp_goal", conversationId: w.id, op: "create", objective: "goal budget fixture" });
	await w.wait(() => w.activity.goal?.status === "active", "initial RPC goal");
	const goalId = w.activity.goal.id;
	await w.submit("/goal budget 14000");
	await w.wait(() => w.activity.goal?.tokenBudget === 14000, "change budget without losing goal on handoff");
	assert.equal(w.activity.goal.id, goalId);
	assert.equal(w.state.omp.interactive.modes.goal, "active");
	await w.submit("/goal budget off");
	await w.wait(() => w.activity.goal?.status === "active" && w.activity.goal.tokenBudget === undefined, "remove budget");
	await w.submit("/goal pause");
	await w.wait(() => w.activity.goal?.status === "paused", "pause native goal");
	const requestId = randomUUID();
	const rejected = await w.request({ type: "prompt", requestId, text: "/goal budget 12000" },
		e => e.type === "prompt_result" && e.requestId === requestId && e.receipt !== "processing");
	assert.equal(rejected.receipt, "rejected");
	assert.equal(w.activity.goal.status, "paused");
	await w.submit("/goal drop");
	await w.wait(() => !w.state.omp.interactive && !w.activity.goal, "return after dropping goal");
}, { noRequests: true });

await offlineCase("native-goal-task", async c => {
	let completed = false;
	c.reply = body => {
		if (!body.tools?.length) return "Goal fixture";
		if (!completed && body.tools.some(t => t.name.endsWith("goal"))) {
			completed = true;
			return { name: "goal", input: { op: "complete" } };
		}
		return "goal-complete";
	};
	const w = await c.start({ settings: goalSettings });
	await w.submit("/goal set native goal task");
	await w.wait(() => w.messages.some(m => textOf(m) === "goal-complete") && !w.state.isStreaming, "goal completion");
	assert(w.messages.some(m => m.role === "user" && textOf(m) === "native goal task"));
	assert(w.messages.some(m => m.role === "toolResult" && textOf(m).includes("Status: complete")));
	assert(!w.state.omp.interactive?.modes.goal);
});

await offlineCase("native-model-switch", async c => {
	const w = await c.start({ cycleModels: true, settings });
	const ui = () => w.state.omp.interactive;
	await interaction(w, { kind: "mode", mode: "plan", action: "enter" });
	await w.wait(() => ui()?.modes.plan, "enter Plan");
	const requestId = randomUUID();
	const result = await w.request({ type: "omp_model_picker", requestId, conversationId: w.id },
		e => e.type === "omp_model_picker_result" && e.requestId === requestId);
	const alt = result.rows.find(r => r.id.endsWith("second"));
	assert(alt && w.state.availableThinkingLevels.includes("low"));
	w.send({ type: "set_thinking", conversationId: w.id, level: "low" });
	await w.wait(() => w.state.thinkingLevel === "low", "native effort");
	w.send({ type: "set_model", conversationId: w.id, modelId: alt.provider + "/" + alt.id });
	await w.wait(() => w.state.model.id === alt.id, "native model");
	await interaction(w, { kind: "mode", mode: "plan", action: "exit" });
	await w.wait(() => !ui(), "Normal");
	assert.equal(w.state.model.id, alt.id);
	assert.equal(w.state.thinkingLevel, "low");
}, { noRequests: true });

await offlineCase("native-plan-disabled", async c => {
	const w = await c.start({ settings: { ...settings, plan: { enabled: false } } });
	const requestId = randomUUID();
	const result = await w.request({ type: "prompt", text: "/plan design fixture", requestId },
		e => e.type === "prompt_result" && e.requestId === requestId && e.receipt !== "processing");
	assert.equal(result.ok, false);
	assert.equal(result.receipt, "rejected");
	await w.wait(() => !w.state.omp.interactive && w.state.omp.ready && w.events.some(m => m.type === "notice" && m.text.includes("plan.enabled")), "rejected and restored");
}, { noRequests: true });
