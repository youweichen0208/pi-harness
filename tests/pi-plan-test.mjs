import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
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
		assert(!JSON.stringify(body.messages).includes(secret));
		assert(JSON.stringify(body.messages).includes("updated plan"));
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
		assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
		assert(!JSON.stringify(wire.messages).includes(secret));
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
		else assert(requestToolNames(body).some(name => name.endsWith("fixture_code")));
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
