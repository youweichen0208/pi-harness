// Exercise session rotation through the same WebSocket and receipt path as the chat UI.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { HandoffStore } from "../dist/server/handoff-store.js";
import { handoffReadInstruction, handoffReadTool } from "../dist/server/handoff.js";
import { unzipSync, strFromU8 } from "fflate";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "handoff-runtime-")));
const agent = join(root, "agent");
mkdirSync(agent);
const requests = [];
const summaryDocument = marker => "# Session Handoff\n" + ["Intent", "Decisions", "Progress", "References", "Verification", "Pending", "Next Action", "Suggested Skills"].map(heading => "## " + heading + "\n" + (heading === "Intent" ? marker : "None")).join("\n");
const model = createServer(async (req, res) => {
	let raw = "";
	for await (const part of req) raw += part;
	requests.push({ body: JSON.parse(raw), res });
});
let harness, ws, state, peer;
const wire = [];
async function until(check, label) {
	for (let i = 0; i < 600; i++) {
		const value = check();
		if (value) return value;
		await sleep(25);
	}
	throw Error(`Timed out: ${label}. Usage: ${JSON.stringify(state?.stats?.contextUsage)}. Notices: ${JSON.stringify(wire.filter(m => m.type === "notice").slice(-3))}. Last messages: ${JSON.stringify(state?.messages?.slice(-2)).slice(-900)}`);
}
const next = () => until(() => requests.shift(), "next model request");
async function respond(turn, delta, stop = "stop", input = 100) {
	if (turn.body.tools?.some(tool => (tool.function?.name ?? tool.name) === handoffReadTool) && JSON.stringify(turn.body.messages).includes(handoffReadInstruction)) {
		turn.res.writeHead(200, { "content-type": "text/event-stream" });
		const chunks = [
			{ role: "assistant", content: "" },
			{ tool_calls: [{ index: 0, id: `handoff-${Date.now()}`, type: "function", function: { name: handoffReadTool, arguments: "{}" } }] },
		];
		for (const [index, delta] of chunks.entries()) turn.res.write(`data: ${JSON.stringify({ id: "local", object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta, finish_reason: index === chunks.length - 1 ? "tool_calls" : null }], usage: { prompt_tokens: input, completion_tokens: 8, total_tokens: input + 8 } })}\n\n`);
		turn.res.end("data: [DONE]\n\n");
		turn = await next();
		const body = JSON.stringify(turn.body.messages);
		assert(turn.body.messages.some(message => message.role === "tool"), "successor persisted the handoff tool result");
		assert(!body.includes(handoffReadInstruction), "consumed handoff instruction leaves the model context");
	}
	turn.res.writeHead(200, { "content-type": "text/event-stream" });
	for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: stop }]) {
		turn.res.write(`data: ${JSON.stringify({ id: "local", object: "chat.completion.chunk", model: "fixture", choices: [choice], usage: { prompt_tokens: input, completion_tokens: 8, total_tokens: input + 8 } })}\n\n`);
	}
	turn.res.end("data: [DONE]\n\n");
	return turn.body;
}
const send = body => ws.send(JSON.stringify(body));
function prompt(text, queue = false) {
	const requestId = randomUUID();
	send({ type: "prompt", text, queue, requestId, conversationId: state.conversationId });
	return requestId;
}
async function start() {
	harness = await startIsolatedHarness({ env: { PI_WEB_HANDOFF_MAX_TOKENS: "1500", HOME: root, USERPROFILE: root, PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: agent } });
	state = undefined;
	ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	ws.on("message", raw => {
		const m = JSON.parse(raw);
		wire.push(m);
		if (m.type === "snapshot") state = m.state;
		if (m.type === "snapshot_delta" && state) state = { ...state, ...m.state, messages: state.messages.concat(m.appended) };
	});
	await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
	send({ type: "hello", clientId: "handoff-check", protocolVersion: PROTOCOL_VERSION });
	await until(() => state && !state.tree?.verifying, "session ready");
}
try {
	const port = await listenIsolated(model);
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${port}`, apiKey: "fixture", models: [{ id: "fixture", contextWindow: 64000, maxTokens: 2048 }] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture", retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1 } }));
	await start();
	prompt("Initialize conversation identity");
	await respond(await next(), { content: "Identity initialized." });
	await until(() => !state.isStreaming && state.messages.some(message => JSON.stringify(message).includes("Identity initialized.")), "initial conversation used");
	send({ type: "new_chat" });
	await until(() => state.conversationId === "c2" && !state.tree?.verifying, "second conversation identity");

	const source = state.sessionFile;
	const sourceSessionId = state.sessionId;
	assert.deepEqual(state.runSettings.handoff, { enabled: true, thresholdPercent: 50 });
	send({ type: "set_handoff", enabled: false, thresholdPercent: 50 });
	await until(() => state.runSettings.handoff.enabled === false, "disabled");
	prompt("SOURCE_PRIVATE_MARKER");
	await respond(await next(), { content: "Source complete." });
	await until(() => state.messages.some(m => JSON.stringify(m).includes("Source complete.")) && !state.isStreaming, "source completed");
	peer = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	const peerMessages = [];
	peer.on("message", data => peerMessages.push(JSON.parse(data)));
	await new Promise(resolve => peer.once("open", resolve));
	peer.send(JSON.stringify({ type: "hello", clientId: "idle-peer", protocolVersion: PROTOCOL_VERSION }));
	const peerState = await until(() => peerMessages.find(m => m.type === "snapshot" && m.state.sessionFile === source)?.state, "peer on original");
	prompt("/skill:handoff");
	const summary = await next();
	assert.equal(summary.body.tools?.length ?? 0, 0);
	assert.equal(summary.body.max_tokens ?? summary.body.max_completion_tokens, 1500);
	prompt("QUEUED_MARKER");
	await until(() => wire.some(m => m.type === "notice" && m.text.includes("消息已排队")), "durable queue");
	await respond(summary, { content: summaryDocument("SUMMARY_MARKER") });
	const delivered = await next();
	const deliveredBody = await respond(delivered, { content: "Queued message delivered." });
	const outgoing = JSON.stringify(deliveredBody.messages);
	assert(outgoing.includes("QUEUED_MARKER") && outgoing.includes("SUMMARY_MARKER") && !outgoing.includes("SOURCE_PRIVATE_MARKER"));
	await until(() => state.sessionFile !== source && state.messages.some(m => JSON.stringify(m).includes("Queued message delivered.")), "handoff complete");
	assert(state.messages.some(m => JSON.stringify(m).includes("SOURCE_PRIVATE_MARKER")));
	const labelRequest = randomUUID();
	peer.send(JSON.stringify({ type: "tree_label", conversationId: peerState.conversationId, reqId: labelRequest, entryId: peerState.messages.find(m => m.role === "user").entryId, label: "stale" }));
	const refused = await until(() => peerMessages.find(m => m.reqId === labelRequest), "archived tree write rejected");
	assert.equal(refused.status, "error");
	assert.match(refused.error, /已归档/);
	const reopenId = randomUUID();
	peer.send(JSON.stringify({ type: "session_reopen", conversationId: peerState.conversationId, reqId: reopenId }));
	assert.equal((await until(() => peerMessages.find(m => m.reqId === reopenId), "reopen current segment")).status, "ok");
	await until(() => peerMessages.some(m => m.state?.sessionId === state.sessionId), "peer moved to successor");
	peer.terminate();
	const target = state.sessionFile;
	assert.equal(existsSync(join(dirname(target), "handoff.md")), false);
	assert(readFileSync(join(dirname(target), "archive.md"), "utf8").includes("SUMMARY_MARKER"));
	const conversationBeforeRestart = state.conversationId;
	ws.terminate(); await harness.stop();
	await start();
	assert.equal(state.sessionFile, target);
	assert.notEqual(state.conversationId, conversationBeforeRestart, "fixture reopens the same segment under a new conversation ID");
	assert.equal(state.runSettings.handoff.enabled, false);
	async function getTrace(archiveId) {
		const reqId = randomUUID();
		send({ type: "trace_get", reqId, conversationId: state.conversationId, archiveId });
		return until(() => wire.find(m => m.type === "trace_result" && m.reqId === reqId), "segment trace");
	}
	const currentTrace = await getTrace();
	assert.equal(currentTrace.trace.sessionId, state.sessionId);
	assert.equal(currentTrace.archiveIds.length, 1);
	assert.equal(currentTrace.trace.runs.length, 1, "pre-restart run survives the conversation ID change");
	const exportCount = wire.filter(message => message.type === "session_export").length;
	send({ type: "trace_chain_export", format: "json", conversationId: state.conversationId, sessionId: "stale-session" });
	await until(() => wire.some(message => message.type === "notice" && message.text.includes("Trace session changed")), "stale chain export feedback");
	assert.equal(wire.filter(message => message.type === "session_export").length, exportCount, "stale request does not create a download");
	prompt("/trace-export conversation");
	const reopenedExport = await until(() => wire.find(message => message.type === "session_export" && message.format === "trace-chain"), "reopened current segment export");
	const reopenedQuery = new URLSearchParams({ clientId: "handoff-check", conversationId: reopenedExport.conversationId, sessionId: reopenedExport.sessionId, token: reopenedExport.token });
	const reopenedResponse = await fetch(`http://127.0.0.1:${harness.port}/api/session-export?${reopenedQuery}`);
	assert.equal(reopenedResponse.status, 200);
	const reopenedChain = await reopenedResponse.json();
	assert.deepEqual(reopenedChain.sessions.map(segment => segment.sessionId), [sourceSessionId, state.sessionId]);
	assert.equal(reopenedChain.sessions.at(-1).runs.length, 1, "chain export retains the pre-restart current-segment run");
	const archivedTrace = await getTrace(currentTrace.archiveIds[0]);
	assert.equal(archivedTrace.trace.sessionId, sourceSessionId);
	const summaryRun = archivedTrace.trace.runs.find(run => run.purpose === "handoff");
	assert(summaryRun?.requests.some(request => request.purpose === "handoff" && request.usage?.output > 0));
	assert(JSON.stringify(archivedTrace.archiveMessages).includes("SOURCE_PRIVATE_MARKER"));
	assert(!JSON.stringify(archivedTrace.archiveMessages).includes("QUEUED_MARKER"));
	assert((await getTrace(randomUUID())).error);
	prompt("/export conversation");
	const result = await until(() => wire.find(m => m.type === "session_export" && m.format === "conversation"), "conversation ZIP");
	const query = new URLSearchParams({ clientId: "handoff-check", conversationId: result.conversationId, sessionId: result.sessionId, token: result.token });
	const response = await fetch(`http://127.0.0.1:${harness.port}/api/session-export?${query}`);
	assert.equal(response.status, 200);
	const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
	assert.equal(JSON.parse(strFromU8(files["index.json"])).length, 2);
	assert(strFromU8(files["sessions/0001/session.jsonl"]).includes("SOURCE_PRIVATE_MARKER"));
	assert(strFromU8(files["sessions/0002/session.jsonl"]).includes("QUEUED_MARKER"));
	assert(files["sessions/0001/session.html"] && files["sessions/0002/session.html"]);
	send({ type: "set_handoff", enabled: true, thresholdPercent: 50 });
	await until(() => state.runSettings.handoff.enabled === true, "enabled");
	prompt("Stay below the boundary");
	await respond(await next(), { content: "Below threshold." }, "stop", 31352);
	await until(() => state.stats?.contextUsage?.percent === 49 && !state.isStreaming, "49 percent stays on source");
	assert.equal(state.sessionFile, target);
	prompt("Finish a long request");
	await respond(await next(), { tool_calls: [{ index: 0, id: "threshold-tool", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "node -e \"process.exit(0)\"" }) } }] }, "tool_calls", 31992);
	const finish = await next();
	assert.equal(state.sessionFile, target, "crossing 50% after a tool waits for the run to settle");
	await respond(finish, { content: "Long request complete." }, "stop", 31992);
	const automatic = await next();
	assert.equal(automatic.body.tools?.length ?? 0, 0);
	await respond(automatic, { content: summaryDocument("SECOND_HANDOFF_MARKER") });
	await until(() => state.sessionFile !== target, "automatic rotation");
	send({ type: "load_handoff_history", conversationId: state.conversationId, sessionId: state.sessionId, loaded: 1 });
	await until(() => state.handoffHistory?.loaded === 2, "older archive");
	assert(state.messages.some(m => JSON.stringify(m).includes("SOURCE_PRIVATE_MARKER")));
	assert.equal(requests.length, 0);
	const committed = state.sessionFile;
	harness.child.kill("SIGKILL"); await harness.stop();
	await start();
	assert.equal(state.sessionFile, committed, "recover committed target before first user request");
	assert.equal(requests.length, 0);
	// Kill this fixture's server while the summary request is outstanding.
	// The queued user input must survive the uncommitted transaction.
	send({ type: "set_handoff", enabled: false, thresholdPercent: 50 });
	await until(() => !state.runSettings.handoff.enabled, "disable after second rotation");
	prompt("Seed the third segment");
	await respond(await next(), { content: "Ready for manual handoff." });
	await until(() => !state.isStreaming && JSON.stringify(state.messages.at(-1)).includes("Ready for manual"), "third segment idle");
	const chainExportCount = wire.filter(message => message.type === "session_export" && message.format === "trace-chain").length;
	prompt("/trace-export conversation");
	const chainExport = await until(() => wire.filter(m => m.type === "session_export" && m.format === "trace-chain")[chainExportCount], "three-segment trace export");
	const chainQuery = new URLSearchParams({ clientId: "handoff-check", conversationId: chainExport.conversationId, sessionId: chainExport.sessionId, token: chainExport.token });
	const chainResponse = await fetch(`http://127.0.0.1:${harness.port}/api/session-export?${chainQuery}`);
	assert.equal(chainResponse.status, 200);
	const chain = await chainResponse.json();
	assert.deepEqual(chain.sessions.map(s => s.sessionId), [sourceSessionId, currentTrace.trace.sessionId, state.sessionId]);
	assert(chain.sessions.slice(0, -1).every(segment => segment.runs.some(run => run.purpose === "handoff" && run.requests.some(request => request.usage?.output > 0))));
	assert(chain.sessions.every(s => s.runs.some(run => run.requests.length)));
	assert.equal(chain.activeSessionId, state.sessionId);
	assert(!JSON.stringify(chain).includes("SOURCE_PRIVATE_MARKER"));
	prompt("/trace-export conversation html");
	const htmlExport = await until(() => wire.find(m => m.type === "session_export" && m.format === "trace-chain-html"), "three-segment HTML trace");
	chainQuery.set("token", htmlExport.token);
	const htmlResponse = await fetch(`http://127.0.0.1:${harness.port}/api/session-export?${chainQuery}`);
	assert.equal(htmlResponse.status, 200);
	const html = await htmlResponse.text();
	assert.deepEqual([...html.matchAll(/<h2>Segment [^<]+<\/h2><code>([^<]+)<\/code>/g)].map(m => m[1]), chain.sessions.map(s => s.sessionId));
	assert.equal([...html.matchAll(/<h3>handoff · /g)].length, 2);
	assert(!html.includes("SOURCE_PRIVATE_MARKER"));
	const stable = state.sessionFile;
	prompt("/skill:handoff");
	const interrupted = await next();
	const requestId = prompt("SURVIVE_CRASH");
	await until(() => wire.some(m => m.type === "prompt_result" && m.requestId === requestId && m.ok), "durable crash receipt");
	harness.child.kill("SIGKILL");
	await harness.stop();
	interrupted.res.destroy();
	await start();
	assert.equal(state.sessionFile, stable);
	const recovered = await next();
	assert.equal(JSON.stringify(recovered.body.messages).split("SURVIVE_CRASH").length, 2);
	await respond(recovered, { content: "Recovered once." });
	await until(() => !state.isStreaming && JSON.stringify(state.messages.at(-1)).includes("Recovered once."), "recovery completed");
	prompt("/skill:handoff");
	await respond(await next(), { content: "invalid summary" });
	await until(() => wire.some(m => m.type === "notice" && m.text.includes("Invalid handoff Markdown")), "invalid summary rejected");
	assert.equal(state.sessionFile, stable);
	ws.terminate(); await harness.stop();
	// Recreate the durable prefix at the crash boundary between claim and SDK admission.
	const inbox = new HandoffStore(join(root, "data"));
	for (const id of ["FIRST_UNCERTAIN", "SECOND_QUEUED"]) inbox.enqueue({ source: stable, client: "handoff-check", text: id, requestId: id, queue: false });
	inbox.claim(inbox.pending("handoff-check", stable)[0]);
	await start();
	await until(() => state.handoffHistory?.uncertainRequestId === "FIRST_UNCERTAIN", "queue paused");
	send({ type: "delete_session", path: source });
	await until(() => wire.some(m => m.type === "notice" && m.text.includes("请先处理交接队列")), "blocked deletion");
	assert.equal(requests.length, 0);
	send({ type: "recover_handoff_input", action: "retry", requestId: "FIRST_UNCERTAIN", conversationId: state.conversationId, sessionId: state.sessionId });
	const first = await next();
	assert(JSON.stringify(first.body.messages).includes("FIRST_UNCERTAIN"));
	assert(!JSON.stringify(first.body.messages).includes("SECOND_QUEUED"));
	await respond(first, { content: "First recovered message completed." });
	const second = await next();
	assert(JSON.stringify(second.body.messages).includes("SECOND_QUEUED"));
	await respond(second, { content: "Second recovered message completed." });
	await until(() => !state.isStreaming && JSON.stringify(state.messages.at(-1)).includes("Second recovered"), "recovered FIFO");
	ws.terminate(); await harness.stop();
	const withdrawInbox = new HandoffStore(join(root, "data"));
	for (const id of ["RETURN_TO_DRAFT", "AFTER_WITHDRAW"]) withdrawInbox.enqueue({ source: stable, client: "handoff-check", text: id, requestId: id, queue: false });
	withdrawInbox.claim(withdrawInbox.pending("handoff-check", stable)[0]);
	await start();
	await until(() => state.handoffHistory?.uncertainRequestId === "RETURN_TO_DRAFT", "withdrawal pending");
	send({ type: "recover_handoff_input", action: "withdraw", requestId: "RETURN_TO_DRAFT", conversationId: state.conversationId, sessionId: state.sessionId });
	const draft = await until(() => wire.find(m => m.type === "queue_recalled" && m.text === "RETURN_TO_DRAFT"), "withdrawn to draft");
	assert.equal(requests.length, 0);
	send({ type: "queue_recall_ack", conversationId: state.conversationId, requestId: draft.requestId });
	const afterWithdraw = await next();
	assert(!JSON.stringify(afterWithdraw.body.messages).includes("RETURN_TO_DRAFT"));
	assert(JSON.stringify(afterWithdraw.body.messages).includes("AFTER_WITHDRAW"));
	await respond(afterWithdraw, { content: "Withdrawal finished." });
	await until(() => !state.isStreaming && JSON.stringify(state.messages.at(-1)).includes("Withdrawal finished"), "resumed after withdrawal");
	console.log("PASS manual and automatic handoff, durable delivery, archive, ZIP and restart");
} finally {
	peer?.terminate(); ws?.terminate();
	await harness?.stop();
	model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
	rmSync(root, { recursive: true, force: true });
}
