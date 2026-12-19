import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mcpFixture } from "./lib/pi-mcp-fixture.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call, nonce } from "./lib/pi-case-utils.mjs";
import { requestToolNames, textOf } from "./lib/pi-workbench.mjs";

const tools = ["ask", "find", "grep", "ls", "read", "submit_plan"];
const mode = { kind: "mode", mode: "plan", action: "enter" };
async function act(wire, action, extra, success = true) {
	const requestId = randomUUID();
	const result = await wire.request({ type: "pi_interaction", requestId, conversationId: wire.id,
		generation: wire.state.plan?.generation, action, ...extra }, e => e.type === "pi_interaction_result" && e.requestId === requestId);
	assert.equal(result.ok, success, result.error ?? JSON.stringify(action));
	return result;
}

function review(wire, action, fields) {
	const { id, revision } = wire.state.plan.review;
	return { kind: "review", reviewId: id, revision, action, ...fields };
}

function indexed(c) {
	const db = new DatabaseSync(join(c.data, "pi", "workbench.sqlite"), { readOnly: true, timeout: 2000 });
	try {
		// The host can save another snapshot during this provider request.
		// Read selection, conversation and intent from one committed view.
		db.exec("BEGIN");
		return { selected: db.prepare("SELECT id FROM selections WHERE owner=?").get(c.clientId).id,
			rows: db.prepare("SELECT metadata FROM conversations WHERE owner=?").all(c.clientId).map(r => JSON.parse(r.metadata)),
			intents: db.prepare("SELECT * FROM plan_handoff_intents WHERE owner=?").all(c.clientId) };
	} finally { db.close(); }
}

await offlineCase("read-only plan, branch review, restart and exactly one fresh execution", async c => {
	const secret = nonce(), title = "Evaluate " + nonce(), text = "# " + title + "\n\nRead the manifest.";
	let executionStarted = false;
	const response = Promise.withResolvers();
	c.reply = (body, n) => {
		if (n <= 2) assert.deepEqual(requestToolNames(body).sort(), tools);
		if (n === 1) return call("submit_plan", { title, text });
		if (n === 2) return "Awaiting review";
		assert.equal(n, 3);
		const sent = JSON.stringify(body.messages);
		assert(sent.includes("## Original request") && sent.includes("Investigate " + secret));
		assert(!sent.includes("Awaiting review"), "planning replies stay out of the fresh context");
		assert(sent.includes("updated plan"));
		const { intents, rows, selected } = indexed(c);
		assert.equal(intents.length, 1);
		assert.equal(intents[0].phase, "committed");
		assert.equal(selected, intents[0].new_id);
		assert.equal(rows.length, 2);
		assert.equal(rows.find(item => item.id === selected).planParent, intents[0].old_id);
		assert.equal(rows.find(item => item.id !== selected).foldedUnder, selected);
		const persisted = readFileSync(intents[0].file, "utf8").trim().split("\n").map(line => JSON.parse(line));
		assert.equal(persisted.find(e => e.type === "message" && e.message.role === "user").message.role, "user");
		assert.equal(persisted[0].parentSession, rows.find(item => item.id !== selected).file);
		executionStarted = true;
		return response.promise;
	};
	let wire = await c.start({ cycleModels: true });
	await wire.submit("/plan");
	assert.deepEqual([...wire.state.tools].sort(), tools);
	const id = wire.id, generation = wire.state.plan.generation, shell = randomUUID();
	const blocked = await wire.request({ type: "prompt", requestId: shell, operation: "bash", text: "echo test > forbidden",
		target: { cwd: c.cwd, conversationId: id, sessionId: id } }, e => e.type === "prompt_result" && e.requestId === shell && e.receipt !== "processing");
	assert.equal(blocked.ok, false);
	assert(!existsSync(join(c.cwd, "forbidden")));
	await wire.turn("Investigate " + secret);
	assert.equal(wire.state.plan.review.title, title);
	const stale = review(wire, "edit", { text: text + "\nupdated plan" });
	await act(wire, stale);
	await act(wire, stale, undefined, false);
	const note = review(wire, "comment", { at: text.indexOf("Read"), quote: "Read", text: "why" });
	await act(wire, { ...note, at: 1 }, undefined, false);
	await act(wire, note);
	const commentId = wire.state.plan.review.comments[0].id;
	wire = await c.restart();
	assert.equal(wire.id, id);
	assert(wire.state.runtime.readOnly);
	assert.equal(wire.state.runtime.runtimeId, undefined);
	assert.equal(wire.state.plan.review.comments[0].id, commentId);
	const remove = review(wire, "uncomment", { commentId });
	await act(wire, remove, { generation }, false);
	await act(wire, mode);
	assert.notEqual(wire.state.plan.generation, generation);
	await act(wire, remove, { generation }, false);
	await act(wire, remove);
	const second = wire.state.plan.review.models.find(m => m.modelId.endsWith("-second"));
	const execution = { provider: second.provider, modelId: second.modelId, thinkingLevel: second.levels.at(-1) };
	const approve = review(wire, "execute", { execution });
	await act(wire, approve, { conversationId: randomUUID() }, false);
	await act(wire, { ...approve, execution: { ...execution, provider: "unknown" } }, undefined, false);
	assert.equal(indexed(c).intents.length, 0);
	try {
		await Promise.all([act(wire, approve), act(wire, approve, undefined, false)]);
		await wire.wait(() => executionStarted && wire.id !== id && wire.state.isStreaming, "commit while the reply is paused");
		assert.equal(wire.state.model.id, execution.modelId);
		assert.equal(wire.state.thinkingLevel, execution.thinkingLevel);
		assert.equal(wire.state.planParent, id);
		assert(!wire.state.plan);
		const users = wire.messages.filter(m => m.role === "user");
		assert.equal(users.length, 1);
		assert(textOf(users[0]).includes("## Original request") && textOf(users[0]).includes("Investigate " + secret), "carries the planning request");
		assert(!wire.messages.some(m => m.role !== "user" && JSON.stringify(m).includes(secret)), "planning exploration stays folded");
		const requestId = randomUUID();
		const previous = await wire.request({ type: "plan_history", conversationId: wire.id, requestId },
			e => e.type === "plan_history_result" && e.requestId === requestId);
		assert(previous.messages.some(m => textOf(m).includes(secret)));
		await act(wire, approve, { conversationId: id, generation }, false);
	} finally { response.resolve("Finished execution"); }
	await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)).includes("Finished execution"), "new answer");
	const child = wire.id;
	wire = await c.restart();
	assert.equal(wire.id, child);
	assert.equal(wire.state.planParent, id);
	assert.equal(c.requests.length, 3);
	const monitor = await (await fetch(c.url + `/api/requests?clientId=${c.clientId}&conversationId=${child}`, { headers: { origin: c.url } })).json();
	assert.deepEqual(monitor.planChain?.map(stage => stage.conversationId), [id], "monitor links the planning conversation");
	assert(monitor.planChain[0].summary.totalRequests >= 1);
	assert.equal(wire.events.filter(e => e.type === "sessions").at(-1).sessions.length, 1);
	wire.send({ type: "delete_session", path: child });
	await wire.wait(() => wire.id !== child && !indexed(c).rows.some(row => row.id === child), "remove only execution");
	assert.equal(indexed(c).rows.find(row => row.id === id)?.foldedUnder, undefined);
	wire = await c.restart();
	wire.send({ type: "switch_conversation", id });
	await wire.wait(() => wire.id === id && wire.messages.some(m => textOf(m).includes(secret)), "retained plan is reachable");
	assert.equal(c.requests.length, 3);
});

for (const strategy of ["keep", "compact"]) {
	await offlineCase(strategy + " context preserves the session and resumes normal tools", async c => {
		const summary = "summary-" + nonce(), parent = nonce();
		c.reply = (body, n) => {
			if (n === 1) return "baseline";
			if (n === 2) return call("submit_plan", { text: "# Continue in place" });
			if (n === 3) return "plan stored";
			if (strategy === "compact" && n === 4) return summary;
			assert(requestToolNames(body).includes("bash"));
			assert(!requestToolNames(body).includes("submit_plan"));
			assert(JSON.stringify(body.messages).includes(strategy === "compact" ? summary : parent));
			return "finished";
		};
		const wire = await c.start({ settings: { compaction: { enabled: true, keepRecentTokens: 128, reserveTokens: 4096 } } });
		await wire.turn((parent + " ").repeat(240));
		await act(wire, mode);
		const originalId = wire.id;
		await wire.turn("Plan for next week");
		const request = review(wire, strategy, { execution: wire.state.plan.review.execution });
		await act(wire, request);
		await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)).includes("finished"), "settled execution");
		assert.equal(wire.id, originalId);
		assert.equal(wire.state.plan, undefined);
		assert.equal(indexed(c).intents[0].phase, "committed");
		assert.equal(indexed(c).rows.length, 1);
		const entries = readFileSync(wire.state.sessionFile, "utf8").trim().split("\n").map(line => JSON.parse(line));
		assert.equal(entries.some(e => e.type === "compaction"), strategy === "compact");
		assert.equal(c.requests.length, strategy === "compact" ? 5 : 4);
	});
}

await offlineCase("listing subagent roles never re-activates the task tool while planning", async c => {
	mkdirSync(join(c.profile, "agents"), { recursive: true });
	writeFileSync(join(c.profile, "agents", "scout.md"), "---\ndescription: Fast explorer\n---\nExplore.\n");
	c.reply = body => {
		assert.deepEqual(requestToolNames(body).sort(), tools);
		return "planning";
	};
	const wire = await c.start();
	assert(wire.state.tools.includes("task"));
	await act(wire, mode);
	// A reload rebuilds the extensions: the role listing re-registers task while the read-only restriction is already in force.
	await wire.submit("/reload");
	assert.deepEqual([...wire.state.tools].sort(), tools);
	await wire.turn("plan something");
	await act(wire, { ...mode, action: "exit" });
	assert(wire.state.tools.includes("task"));
});

await offlineCase("plan state follows the active branch across navigation and reload", async c => {
	c.reply = (_, n) => n === 1 ? "Before planning" : n === 2 ? call("submit_plan", { text: "# Branch A" }) : "Review A";
	const wire = await c.start();
	await wire.turn("root");
	const root = wire.state.tree.leafId;
	await act(wire, mode);
	await wire.turn("prepare A");
	const branch = wire.state.tree.leafId;
	const action = review(wire, "edit", { text: "# Branch B" });
	async function navigate(targetId) {
		const reqId = randomUUID();
		const result = await wire.request({ type: "tree_navigate", targetId, conversationId: wire.id, reqId, summary: "none" },
			event => event.type === "tree_navigate_result" && event.reqId === reqId);
		assert.equal(result.status, "ok", result.error);
	}
	await navigate(root);
	assert(!wire.state.plan);
	assert(wire.state.tools.includes("bash"));
	await act(wire, action, { generation: wire.state.runtime.runtimeId }, false);
	await navigate(branch);
	assert.equal(wire.state.plan.review.text, "# Branch A");
	assert.deepEqual([...wire.state.tools].sort(), tools);
	await act(wire, review(wire, "cancel"));
	await wire.submit("/reload");
	assert.deepEqual([...wire.state.tools].sort(), tools);
	await wire.submit("/plan-review");
	assert.equal(wire.state.plan.review.text, "# Branch A");
});

await offlineCase("plan stays read-only when real MCP reconnects and restores normal mode", async c => {
	const { log } = await mcpFixture(c);
	const wire = await c.start();
	await act(wire, mode);
	c.reply = (body, n) => {
		if (n <= 2) assert.deepEqual(requestToolNames(body).sort(), tools);
		else {
			const names = requestToolNames(body);
			assert(names.some(name => name.endsWith("fixture_code")));
			assert(names.includes("bash") && names.includes("write") && names.includes("edit"),
				`Expected bash/write/edit after restart+exit, got: ${names.join(", ")}`);
		}
		return "ready";
	};
	await wire.turn("Inspect safely");
	await wire.submit("/reload");
	await wire.turn("Inspect safely again");
	const reconnected = await c.restart();
	assert(reconnected.state.plan?.modes.plan);
	await act(reconnected, { ...mode, action: "exit" });
	assert(!reconnected.state.plan);
	await reconnected.turn("Use normal tools");
	assert(!readFileSync(log, "utf8").includes("tools/call"));
});

for (const strategy of ["execute", "keep"]) {
	await offlineCase(`pre-commit ${strategy} approval failure keeps review card intact and allows retry`, async c => {
		const extDir = join(c.profile, "extensions");
		mkdirSync(extDir, { recursive: true });
		if (strategy === "execute") {
			writeFileSync(join(extDir, "block-once.js"), `let blocked = false;
export default function (pi) {
	pi.on("session_before_switch", () => {
		if (!blocked) { blocked = true; return { cancel: true }; }
	});
}\n`);
		} else {
			writeFileSync(join(extDir, "block-once.js"), `import { existsSync, unlinkSync } from "node:fs";
export default function (pi) {
	pi.on("input", (ev) => {
		if (ev.text?.startsWith("Implement the approved plan below.") && existsSync(${JSON.stringify(join(c.cwd, ".block-keep"))})) {
			unlinkSync(${JSON.stringify(join(c.cwd, ".block-keep"))});
			return { action: "handled" };
		}
	});
}\n`);
			writeFileSync(join(c.cwd, ".block-keep"), "1");
		}
		c.reply = (_, n) => {
			if (n === 1) return call("submit_plan", { text: "# Keep my plan\n\nStep 1" });
			if (n === 2) return "Ready to review";
			return "Retried execution succeeded";
		};
		const wire = await c.start();
		await act(wire, mode);
		await wire.turn("Plan something");
		assert.equal(wire.state.plan?.review?.title, "Keep my plan");
		const initialRev = wire.state.plan.review.revision;
		const initialRuntime = wire.state.runtime.runtimeId;
		const firstApprove = review(wire, strategy, { execution: wire.state.plan.review.execution });
		await act(wire, firstApprove, undefined, false);
		if (strategy === "execute") {
			// Zero-side-effect cancellation keeps the Worker alive and bumps revision immediately.
			await wire.wait(() => wire.state.plan?.review?.revision === initialRev + 1, "bumped review revision");
			assert.equal(wire.state.runtime.runtimeId, initialRuntime, "clean preflight cancel should not tear down Worker");
			assert(!wire.state.runtime.interrupted, "clean preflight cancel should not mark session interrupted");
		} else {
			await wire.wait(() => !!wire.state.runtime?.interrupted && wire.state.plan?.review?.revision === initialRev + 1,
				"interrupted keep failure bumps revision");
			await act(wire, mode);
		}
		assert.equal(wire.state.plan?.review?.title, "Keep my plan");
		// Replaying the burned revision must still be rejected.
		await act(wire, firstApprove, undefined, false);
		// Retrying with the bumped revision succeeds seamlessly.
		const retryApprove = review(wire, strategy, { execution: wire.state.plan.review.execution });
		await act(wire, retryApprove);
		await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)).includes("Retried execution succeeded"),
			"retried plan execution settled");
	});
}

await offlineCase("compact approval failure keeps review card intact and allows retry", async c => {
	const extDir = join(c.profile, "extensions");
	mkdirSync(extDir, { recursive: true });
	writeFileSync(join(extDir, "block-compact-once.js"), `let blocked = false;
export default function (pi) {
	pi.on("session_before_compact", () => {
		if (!blocked) { blocked = true; return { cancel: true }; }
	});
}\n`);
	c.reply = (_, n) => {
		if (n === 1) return "baseline";
		if (n === 2) return call("submit_plan", { text: "# Compact retry plan\n\nStep 1" });
		if (n === 3) return "Ready to review";
		if (n === 4) return "compaction summary ok";
		return "Compact execution succeeded";
	};
	const wire = await c.start({ settings: { compaction: { enabled: true, keepRecentTokens: 128, reserveTokens: 4096 } } });
	await wire.turn("context ".repeat(240));
	await act(wire, mode);
	await wire.turn("Plan compact retry");
	const initialRev = wire.state.plan.review.revision;
	const initialRuntime = wire.state.runtime.runtimeId;
	const failedApprove = review(wire, "compact", { execution: wire.state.plan.review.execution });
	await act(wire, failedApprove, undefined, false);
	await wire.wait(() => wire.state.plan?.review?.revision === initialRev + 1, "bumped revision after compact failure");
	assert.equal(wire.state.runtime.runtimeId, initialRuntime, "clean compact preflight failure keeps Worker alive");
	assert(!wire.state.runtime.interrupted);
	const retryApprove = review(wire, "compact", { execution: wire.state.plan.review.execution });
	await act(wire, retryApprove);
	await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)).includes("Compact execution succeeded"),
		"retried compact execution settled");
});

await offlineCase("/plan <prompt> with attachments enters plan mode and delivers attached files", async c => {
	const token = "attach-" + nonce();
	writeFileSync(join(c.cwd, "spec.txt"), token + "\n");
	c.reply = body => {
		assert.deepEqual(requestToolNames(body).sort(), tools);
		const text = JSON.stringify(body.messages);
		assert(text.includes("Design with spec"), "Expected stripped /plan prompt text");
		assert(text.includes(token), "Expected inline attachment content in plan prompt");
		return "planned with spec";
	};
	const wire = await c.start();
	const requestId = randomUUID();
	const res = await wire.request({
		type: "prompt", requestId, text: "/plan Design with spec",
		attachments: [{ path: "spec.txt", mode: "inline" }],
		target: { cwd: c.cwd, conversationId: wire.id, sessionId: wire.id },
	}, e => e.type === "prompt_result" && e.requestId === requestId && e.receipt !== "processing");
	assert.equal(res.ok, true, res.error);
	assert.notEqual(res.attachmentsConsumed, false);
	await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)).includes("planned with spec"), "plan turn settled");
	assert(wire.state.plan?.modes.plan);
});

await offlineCase("clients cannot send the host-only bump action", async c => {
	const title = "Guard " + nonce(), text = "# " + title + "\n\nRead the manifest.";
	c.reply = (_, n) => n === 1 ? call("submit_plan", { title, text }) : "Awaiting review";
	const wire = await c.start();
	await act(wire, mode);
	await wire.turn("Investigate");
	const { id: reviewId, revision } = wire.state.plan.review;
	await act(wire, { kind: "bump", reviewId, revision }, undefined, false);
	await act(wire, { kind: "nonsense" }, undefined, false);
	assert.equal(wire.state.plan.review.revision, revision, "a rejected action must not change the review");
	await act(wire, review(wire, "edit", { text: text + "\nupdated" }));
	await wire.wait(() => wire.state.plan.review.text.endsWith("updated"), "valid edit still applies");
	assert(wire.state.plan.review.revision > revision);
});

await offlineCase("a model proposal opens a one-click card and read-only planning starts mid-run", async c => {
	const title = "Proposed " + nonce(), text = "# " + title + "\n\nRead the manifest.", reason = "Cross-cutting " + nonce();
	c.reply = (body, n) => {
		const names = requestToolNames(body).sort();
		if (n === 1) {
			assert(names.includes("request_plan_mode") && names.includes("bash"));
			return call("request_plan_mode", { reason });
		}
		assert.deepEqual(names, tools);
		return n === 2 ? call("submit_plan", { title, text }) : "Awaiting review";
	};
	const wire = await c.start();
	assert(wire.state.tools.includes("request_plan_mode"));
	const turn = wire.turn("Redesign the wire protocol");
	await wire.wait(() => wire.state.plan?.panel, "plan proposal card");
	const { form, revision } = wire.state.plan.panel;
	assert.equal(form.questions[0].context, reason);
	assert.deepEqual(form.questions[0].options, ["Enter Plan mode", "Continue without a plan"]);
	assert(!wire.state.plan.modes.plan, "nothing is read-only before the user's click");
	assert(wire.state.tools.includes("bash"));
	await act(wire, { kind: "control", revision, id: form.id + "/option:0" });
	await turn;
	assert.deepEqual([...wire.state.tools].sort(), tools);
	assert.equal(wire.state.plan.modes.plan, "active");
	assert.equal(wire.state.plan.review.title, title);
	assert.equal(wire.state.plan.panel, undefined);
	assert.equal(c.requests.length, 3);
});

await offlineCase("a declined proposal keeps normal tools and is never asked twice", async c => {
	c.reply = (_, n) => n === 1 || n === 3 ? call("request_plan_mode", { reason: "Large change " + n }) : "Continuing";
	const wire = await c.start();
	const turn = wire.turn("Refactor everything");
	await wire.wait(() => wire.state.plan?.panel, "plan proposal card");
	const { form, revision } = wire.state.plan.panel;
	await act(wire, { kind: "control", revision, id: form.id + "/option:1" });
	await turn;
	assert(!wire.state.plan?.modes.plan);
	assert(wire.state.tools.includes("bash") && !wire.state.tools.includes("submit_plan"));
	await wire.turn("Refactor everything again");
	assert.equal(wire.state.plan?.panel, undefined, "a declined proposal never reopens");
	assert(!wire.state.plan?.modes.plan);
	assert.match(textOf(wire.messages.findLast(m => m.role === "toolResult")), /already declined/);
});
