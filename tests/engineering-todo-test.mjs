// Drive the real SDK one local model response at a time. Never synthesize a Todo entry.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "engineering-todo-")));
const agent = join(root, "agent");
mkdirSync(agent);
const requests = [];
const model = createServer(async (req, res) => {
	let raw = "";
	for await (const part of req) raw += part;
	requests.push({ body: JSON.parse(raw), res });
});
let harness, ws, state;
const wire = [];
async function until(check, label) {
	for (let i = 0; i < 600; i++) {
		const value = check();
		if (value) return value;
		await sleep(25);
	}
	throw Error(`Timed out: ${label}. Last messages: ${JSON.stringify(state?.messages?.slice(-2)).slice(-900)}`);
}
const next = () => until(() => requests.shift(), "next model request");
function respond(turn, delta, stop = "stop") {
	turn.res.writeHead(200, { "content-type": "text/event-stream" });
	for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: stop }]) {
		turn.res.write(`data: ${JSON.stringify({ id: "local", object: "chat.completion.chunk", model: "fixture", choices: [choice], usage: { prompt_tokens: 100, completion_tokens: 8, total_tokens: 108 } })}\n\n`);
	}
	turn.res.end("data: [DONE]\n\n");
}
const answer = turn => respond(turn, { content: "Fixture answer" });
function tool(turn, name, args, id = randomUUID()) {
	respond(turn, { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
	return id;
}
const todo = (turn, args, id) => tool(turn, "engineering_todo", args, id);
function result(turn) {
	const value = turn.body.messages.findLast(m => m.role === "tool");
	assert(value, "model received a tool response");
	return JSON.parse(value.content);
}
const entries = () => readFileSync(state.sessionFile, "utf8").trim().split("\n").map(line => JSON.parse(line));
const send = body => ws.send(JSON.stringify(body));
function prompt(text, queue = false) {
	const requestId = randomUUID();
	send({ type: "prompt", text, queue, requestId, conversationId: state.conversationId });
	return requestId;
}
async function start(guard = "1") {
	harness = await startIsolatedHarness({ env: { PI_WEB_TOOL_LOOP_GUARD: guard, HOME: root, USERPROFILE: root, PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: agent } });
	state = undefined;
	ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	ws.on("message", raw => {
		const m = JSON.parse(raw);
		wire.push(m);
		if (m.type === "snapshot") state = m.state;
		if (m.type === "snapshot_delta" && state) state = { ...state, ...m.state, messages: state.messages.concat(m.appended) };
	});
	await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
	send({ type: "hello", clientId: "todo-check", protocolVersion: PROTOCOL_VERSION });
	await until(() => state && !state.tree?.verifying, "session ready");
}
const idle = () => until(() => !state.isStreaming, "idle");
async function navigate(targetId) {
	const reqId = randomUUID();
	send({ type: "tree_navigate", reqId, conversationId: state.conversationId, targetId, summary: "none" });
	const result = await until(() => wire.find(m => m.type === "tree_navigate_result" && m.reqId === reqId), "navigation");
	assert.equal(result.status, "ok", JSON.stringify(result));
}
try {
	const port = await listenIsolated(model);
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${port}`, apiKey: "fixture", models: [{ id: "fixture", contextWindow: 64000, maxTokens: 2048 }] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture", retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1 } }));
	await start();
	assert.equal(state.engineeringTodo, null);
	// Native explicit expansion and the actual calls of a scripted plan-only turn.
	// The live evaluation separately measures whether a model chooses this behavior.
	writeFileSync(join(root, "fixture.js"), "export const label = 'before';\n");
	for (const [name, request, titles] of [
		["bug-fix", "Plan only: investigate a wrong label and outline its repair.", ["Repair the reported label"]],
		["small-change", "只做计划：修改标签并调整标题。", ["修改标签", "调整标题"]],
	]) {
		prompt(`/skill:${name} ${request}`);
		let turn = await next();
		const expanded = JSON.stringify(turn.body.messages.findLast(m => m.role === "user" && JSON.stringify(m).includes(request)));
		assert(expanded.includes(`/skills/${name}/SKILL.md`));
		assert.match(expanded, /plan-only request.*entire request/);
		assert.match(expanded, /public contract.*persistence.*cross-module design/);
		tool(turn, "read", { path: "fixture.js" });
		turn = await next();
		todo(turn, { action: "create", items: titles });
		turn = await next();
		const planned = result(turn);
		assert.deepEqual(planned.items.map(i => [i.title, i.status]), titles.map(title => [title, "pending"]));
		answer(turn);
		await until(() => !state.isStreaming && state.engineeringTodo?.taskId === planned.taskId, "plan delivered");
		const branchEntries = entries();
		const latest = branchEntries.findLastIndex(e => e.type === "message" && e.message.role === "user");
		assert.deepEqual(branchEntries.slice(latest).filter(e => e.message?.role === "toolResult").map(e => e.message.toolName), ["read", "engineering_todo"]);
		assert.equal(readFileSync(join(root, "fixture.js"), "utf8"), "export const label = 'before';\n");
	}
	prompt("Run and verify A");
	let turn = await next();
	todo(turn, { action: "create", items: ["Verify A"] });
	turn = await next();
	const a = result(turn);
	assert.equal(a.revision, 1);
	for (let count = 1; count <= 3; count++) {
		todo(turn, { action: "get" });
		turn = await next();
		assert.equal(result(turn).taskId, a.taskId);
		assert.equal(JSON.stringify(turn.body.messages).includes("Three consecutive identical tool calls"), count === 3);
	}
	const command = 'node -e "const fs=require(\'node:fs\');const timer=setInterval(()=>{if(fs.existsSync(\'release-test\')){clearInterval(timer);console.log(\'PASS A\')}},40)"';
	const cmd = tool(turn, "bash", { command, background: true, timeout: 90 });
	turn = await next();
	assert.equal(result(turn).engineeringTaskId, a.taskId);
	answer(turn);
	await until(() => !state.isStreaming && state.backgroundCommands.some(c => c.id === cmd && c.state === "background"), "agent idle with test running");
	assert.equal(state.engineeringTodo.items[0].status, "pending");
	const bRequest = prompt("Independent B");
	turn = await next();
	await until(() => state.isStreaming && state.engineeringTodo === null, "empty B binding");
	todo(turn, { action: "create", items: ["B first", "B second"] });
	turn = await next();
	const b = result(turn);
	await until(() => state.engineeringTodo?.taskId === b.taskId, "B bound");
	prompt("withdraw this", true);
	await until(() => state.queue.followUp.includes("withdraw this"), "queued");
	assert.equal(state.engineeringTodo.taskId, b.taskId);
	send({ type: "recall_queue", conversationId: state.conversationId, requestId: "withdraw" });
	await until(() => !state.queue.followUp.length, "queue withdrawn");
	assert.equal(state.engineeringTodo.taskId, b.taskId);
	writeFileSync(join(root, "release-test"), "");
	await until(() => state.backgroundCommands.find(c => c.id === cmd)?.state === "done", "test process exited");
	assert.equal(entries().findLast(e => e.data?.version?.taskId === a.taskId).data.version.items[0].status, "pending");
	answer(turn);
	turn = await next();
	assert(turn.body.messages.some(m => {
		for (const text of typeof m.content === "string" ? [m.content] : (m.content ?? []).map(b => b.text)) {
			try { if (JSON.parse(text).some(c => c.id === cmd && c.output.trim() === "PASS A")) return true; } catch {}
		}
		return false;
	}), "delivered background result");
	assert.equal(state.backgroundCommands.find(c => c.id === cmd).output.trim(), "PASS A");
	const updateA = { action: "update", taskId: a.taskId, revision: 1, itemId: a.items[0].id, status: "completed", evidence: "Verified exit 0 and PASS A" };
	todo(turn, updateA);
	turn = await next();
	assert.match(turn.body.messages.findLast(m => m.role === "tool").content, /not bound/);
	todo(turn, { ...updateA, taskId: b.taskId, itemId: b.items[0].id, commandId: cmd });
	turn = await next();
	assert.match(turn.body.messages.findLast(m => m.role === "tool").content, /not bound/);
	todo(turn, { ...updateA, commandId: cmd });
	turn = await next();
	assert.equal(result(turn).items[0].status, "completed");
	assert.equal(state.engineeringTodo.taskId, b.taskId);
	const steerRequest = prompt("Continue B, add a third outcome");
	await until(() => state.queue.steering.length, "steer waiting");
	answer(turn);
	turn = await next();
	await until(() => state.engineeringTodo === null, "consumed steer clears binding");
	todo(turn, { action: "resume", taskId: b.taskId, revision: 1 });
	turn = await next();
	const append = { action: "append", taskId: b.taskId, revision: 1, items: ["B third"] };
	const duplicate = todo(turn, append);
	turn = await next();
	assert.equal(result(turn).items.length, 3);
	todo(turn, append, duplicate);
	turn = await next();
	assert.equal(result(turn).revision, 2);
	todo(turn, append);
	turn = await next();
	assert.equal(result(turn).current.revision, 2);
	todo(turn, { ...append, items: ["Different payload"] }, duplicate);
	turn = await next();
	assert.match(turn.body.messages.findLast(m => m.role === "tool").content, /different arguments/);
	const updateB = { action: "update", taskId: b.taskId, itemId: b.items[0].id };
	todo(turn, { ...updateB, status: "completed", revision: 2 });
	turn = await next();
	assert.equal(result(turn).revision, 3);
	todo(turn, { ...updateB, status: "in_progress", revision: 3 });
	turn = await next();
	assert.match(turn.body.messages.findLast(m => m.role === "tool").content, /reason/);
	todo(turn, { ...updateB, status: "in_progress", revision: 3, evidence: "Acceptance regressed" });
	turn = await next();
	assert.equal(result(turn).revision, 4);
	prompt("Another independent follow-up", true);
	await until(() => state.queue.followUp.length, "follow-up waiting");
	assert.equal(state.engineeringTodo.taskId, b.taskId);
	answer(turn);
	turn = await next();
	await until(() => state.engineeringTodo === null, "follow-up consumed");
	answer(turn);
	await idle();
	send({ type: "trace_get", reqId: "queued-run", conversationId: state.conversationId });
	const { trace } = await until(() => wire.find(m => m.type === "trace_result" && m.reqId === "queued-run"), "request trace");
	const run = id => trace.hostRequests.find(r => r.hostRequestId === id)?.runId;
	assert(run(bRequest));
	assert.equal(run(steerRequest), run(bRequest), "two user requests consumed in one native run");
	const oldRequest = state.engineeringRequestId;
	await navigate(oldRequest);
	await until(() => state.engineeringTodo?.revision === 4, "branch restoration");
	const sessionFile = state.sessionFile;
	prompt("Edit follow-up and resume B");
	turn = await next();
	assert(!JSON.stringify(turn.body.messages).includes("Another independent follow-up"));
	todo(turn, { action: "resume", taskId: b.taskId, revision: 4 });
	turn = await next();
	answer(turn);
	await until(() => state.engineeringTodo?.revision === 4 && !state.isStreaming, "edited branch bound");
	ws.close(); await harness.stop();
	await start();
	assert.equal(state.sessionFile, sessionFile);
	assert.equal(state.engineeringTodo.revision, 4);
	assert.equal(state.engineeringTodo.items[0].evidence, "Acceptance regressed");
	prompt("/compact");
	await until(() => {
		const request = requests.shift();
		if (request) answer(request);
		return entries().some(e => e.type === "compaction") && !state.isStreaming;
	}, "native compaction");
	prompt("Continue after compaction");
	turn = await next();
	assert.match(JSON.stringify(turn.body.messages), /Prior list available for explicit resumption/);
	todo(turn, { action: "get" });
	turn = await next();
	assert.equal(result(turn).taskId, b.taskId);
	todo(turn, { action: "resume", taskId: b.taskId, revision: 4 });
	turn = await next();
	assert.doesNotMatch(JSON.stringify(turn.body.messages), /Current engineering Todo|Read with engineering_todo get/);
	todo(turn, { ...updateB, revision: 4, status: "completed", evidence: "Rerun passed" });
	turn = await next();
	assert.equal(result(turn).revision, 5);
	answer(turn);
	await until(() => state.engineeringTodo?.revision === 5 && !state.isStreaming, "final snapshot");
	assert(wire.some(m => m.type === "snapshot_delta" && !Object.hasOwn(m.state, "engineeringTodo")));
	assert(wire.some(m => m.type === "snapshot_delta" && m.state.engineeringTodo === null));
	const bEntry = entries().find(e => e.type === "message" && e.message.role === "user" && JSON.stringify(e.message.content).includes("Independent B"));
	await navigate(bEntry.id);
	await until(() => state.engineeringTodo?.taskId === a.taskId, "return to A before B was consumed");
	assert.equal(state.engineeringTodo.revision, 1, "late update from the abandoned path stays on that path");
	// #220: a tool the loop guard covers gets one hint in the tool result and no context nudge.
	prompt("Repeat a read three times");
	turn = await next();
	for (let count = 1; count <= 3; count++) {
		tool(turn, "read", { path: "fixture.js" });
		turn = await next();
		const toolMessage = JSON.stringify(turn.body.messages.findLast(m => m.role === "tool"));
		assert.match(toolMessage, /export const label/);
		assert.equal(/Repeated call guard/.test(toolMessage), count === 3, "the tool result carries the hint only on the third identical call");
		assert.doesNotMatch(JSON.stringify(turn.body.messages), /Three consecutive identical tool calls/, "the context nudge stays off for guarded tools");
	}
	answer(turn);
	await idle();
	// Mid-run reminder: the entry hint never repeats during tool turns, so a bound list with
	// open items is nudged once the model leaves it untouched for three tool turns.
	prompt("Keep working without updating the list");
	turn = await next();
	todo(turn, { action: "create", items: ["Silent work"] });
	turn = await next();
	const silentList = result(turn);
	for (let count = 1; count <= 4; count++) {
		tool(turn, "read", { path: "fixture.js" });
		turn = await next();
		assert.equal(/is still at revision/.test(JSON.stringify(turn.body.messages)), count === 3, "the reminder fires only on the third silent tool turn");
	}
	todo(turn, { action: "update", taskId: silentList.taskId, revision: 1, itemId: silentList.items[0].id, status: "in_progress" });
	turn = await next();
	assert.equal(result(turn).items[0].status, "in_progress");
	tool(turn, "read", { path: "fixture.js" });
	turn = await next();
	assert.doesNotMatch(JSON.stringify(turn.body.messages), /is still at revision/, "an update resets the silent count");
	todo(turn, { action: "update", taskId: silentList.taskId, revision: 2, itemId: silentList.items[0].id, status: "completed", evidence: "Fixture verified" });
	turn = await next();
	assert.equal(result(turn).items[0].status, "completed");
	for (let count = 1; count <= 3; count++) {
		tool(turn, "read", { path: "fixture.js" });
		turn = await next();
		assert.doesNotMatch(JSON.stringify(turn.body.messages), /is still at revision/, "a finished list is never reminded");
	}
	answer(turn);
	await idle();
	ws.close(); await harness.stop();
	await start("0");
	prompt("Read the fixture three times with the result guard disabled");
	turn = await next();
	for (let count = 1; count <= 3; count++) {
		tool(turn, "read", { path: "fixture.js" });
		turn = await next();
		assert.doesNotMatch(JSON.stringify(turn.body.messages.findLast(m => m.role === "tool")), /Repeated call guard/);
		assert.equal(JSON.stringify(turn.body.messages).includes("Three consecutive identical tool calls"), count === 3);
	}
	answer(turn); await idle();
	console.log("PASS consumed requests, background verification, CAS, idempotence, branch edit, restart and compaction");
} finally {
	ws?.terminate();
	await harness?.stop();
	model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
	rmSync(root, { recursive: true, force: true });
}
