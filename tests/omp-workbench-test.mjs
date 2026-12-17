import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
// Ordinary WebSocket entry, with the pinned runtime and a disposable OMP profile.
import { removeOmpFixture, cachedOmp } from "./lib/remove-omp-fixture.mjs";
import assert from "node:assert/strict";
import { writeProfile } from "./lib/omp-profile.mjs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { ensureOmp } from "#omp-runtime";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = await mkdtemp(join(tmpdir(), "omp-workbench-"));
const home = join(root, "home"), profile = join(home, ".omp", "agent"), cwd = join(root, "workspace"), data = join(root, "data");
const cache = process.env.PI_WEB_OMP_CACHE_DIR ?? join(tmpdir(), "pi-harness-test-omp");
const requests = [];
const interruptedTag = "workbench-" + randomUUID();
const backgroundPrompt = "Background verification " + randomUUID();
const backgroundOutput = "finished-" + randomUUID();
const backgroundTool = process.argv.find(arg => arg.startsWith("--background="))?.slice(13) ?? "bash";
assert(["bash", "task", "eval"].includes(backgroundTool));
const childPrompt = "Return the verification result " + randomUUID();
let releaseJob;
const released = new Promise(resolve => { releaseJob = resolve; });
let backgroundCalls = 0;
const model = createServer(async (req, res) => {
	if (req.url === "/background-result") { await released; res.end(backgroundOutput); return; }
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[{"id":"mock","object":"model"}]}'); return; }
	let raw = ""; for await (const chunk of req) raw += chunk;
	const body = JSON.parse(raw);
	const prompt = JSON.stringify(body.messages?.findLast(m => m.role === "user")?.content ?? "");
	const tag = prompt.match(/workbench-[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0];
	if (tag) requests.push(tag);
	res.writeHead(200, { "content-type": "text/event-stream" });
	const delta = (part, finish_reason = null) => res.write("data: " + JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: "mock", choices: [{ index: 0, delta: part, finish_reason }] }) + "\n\n");
	const done = text => {
		delta({ role: "assistant", content: text });
		delta({}, "stop"); res.end("data: [DONE]\n\n");
	};
	if (body.messages.some(m => JSON.stringify(m.content).includes(backgroundPrompt))) {
		backgroundCalls++;
		if (backgroundCalls === 1) {
			const tool = body.tools.find(t => t.function?.name.replace(/^_/, "") === backgroundTool);
			if (tool) {
				const args = {
					bash: { command: "node wait-for-result.cjs", timeout: 120 },
					eval: { language: "js", code: 'console.log(await (await fetch("http://127.0.0.1:' + model.address().port + '/background-result")).text())', timeout: 120 },
					task: { context: "Independent local verification", tasks: [{ agent: "scout", name: "Probe", task: childPrompt, solutionSpace: "Return the supplied result." }] },
				};
				delta({ role: "assistant", tool_calls: [{ index: 0, id: "call_background", type: "function", function: {
					name: tool.function.name, arguments: JSON.stringify(args[backgroundTool]) } }] });
				delta({}, "tool_calls"); res.end("data: [DONE]\n\n"); return;
			}
		}
		const finished = JSON.stringify(body.messages).includes(backgroundOutput);
		done(finished ? "Received " + backgroundOutput : "Waiting for the job."); return;
	}
	if (body.messages.some(m => m.role === "user" && JSON.stringify(m.content).includes(childPrompt))) {
		await released; done(backgroundOutput); return;
	}
	if (tag && tag !== interruptedTag) delta({ role: "assistant", reasoning_content: "Analyzing " + tag });
	delta({ role: "assistant", content: tag ? "streaming " : "391" });
	// Keep this request in flight until the test terminates its owning worker.
	if (tag === interruptedTag) return;
	if (tag) await sleep(300);
	delta({ content: tag ?? "" }); delta({}, "stop"); res.end("data: [DONE]\n\n");
});
const clients = new Set();
let harness;
async function connect(id, wikiCwd, expectModel = true, wikiWindow = false) {
	const ws = new WebSocket("ws://127.0.0.1:" + harness.port + "/ws");
	clients.add(ws);
	const events = [];
	let state;
	ws.on("message", raw => {
		const m = JSON.parse(raw); events.push(m);
		if (m.type === "snapshot") state = m.state;
		if (m.type === "snapshot_delta" && state?.rev === m.baseRev) state = { ...m.state, messages: [...state.messages, ...m.appended] };
	});
	const send = msg => ws.send(JSON.stringify(msg));
	const wait = async (test, name, timeoutMs = 40000) => {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) { if (test()) return; await sleep(20); }
		throw Error("Timed out " + name + ": " + JSON.stringify(events.filter(m => m.type === "notice").slice(-4)) + " state=" + JSON.stringify({ model: state?.model, error: state?.errorMessage, running: state?.isStreaming, messages: state?.messages.map(m => [m.role, m.content.map(b => b.text?.slice(0,120))]), requests, recent: events.slice(-12).map(e => [e.type, e.rev, e.baseRev, e.state?.isStreaming, e.appended?.length]) }) + " " + harness.logs);
	};
	await new Promise((r, j) => { ws.once("open", r); ws.once("error", j); });
	send({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: id, wikiCwd, wikiWindow: wikiWindow || undefined });
	await wait(() => events.some(m => m.type === "ready") && (expectModel ? state?.omp?.ready : state?.omp?.needsModel && state.errorMessage?.includes("model")), "initial model state");
	return { ws, send, wait, events, get state() { return state; } };
}
try {
	await ensureOmp(cache);
	await Promise.all([profile, cwd].map(p => mkdir(p, { recursive: true })));
	const port = await listenIsolated(model);
	const env = { PI_WEB_OMP_CACHE_DIR: cache, PI_WEB_OMP_HOME: home, PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data };
	const mock = { providers: { mock: { api: "openai-completions", baseUrl: "http://127.0.0.1:" + port + "/v1", apiKey: "fixture-only", models: [{ id: "mock", name: "Workbench mock", reasoning: true, input: ["text"], contextWindow: 65536, maxTokens: 2048 }] } } };
	writeProfile(home, mock);
	writeProfile(join(data, "omp", "profiles", "wiki"), mock);
	await writeFile(join(cwd, "note.md"), "# Library\nWiki resource fixture");
	harness = await startIsolatedHarness({ env });
	const a = await connect("client-a"), b = await connect("client-b");
	const id = a.state.sessionId;
	assert.notEqual(id, b.state.sessionId);
	const tag = "workbench-" + randomUUID();
	const fixtureSecret = "synthetic-" + randomUUID();
	const request = { type: "prompt", text: tag + " api_key=" + fixtureSecret, requestId: randomUUID(), target: { cwd: a.state.cwd, conversationId: a.state.conversationId, sessionId: id } };
	a.send(request);
	await a.wait(() => a.events.some(e => e.state?.streamingMessage), "stream");
	await a.wait(() => !a.state.isStreaming && a.state.messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes(tag)), "answer");
	const replyMsg = a.state.messages.findLast(m => m.role === "assistant");
	const thinkingBlock = replyMsg?.content.find(b => b.type === "thinking");
	assert(thinkingBlock?.thinking?.includes("Analyzing " + tag), "settled assistant message must keep OMP thinking text");
	assert(thinkingBlock?.displaySummary?.includes("Analyzing " + tag), "settled assistant message must expose OMP thinking displaySummary");
	assert(a.events.some(e => e.type === "message_delta" && e.assistantMessageEvent?.type === "thinking_delta" && e.assistantMessageEvent?.summaryDelta === true), "live OMP thinking delta must mark summaryDelta");
	assert(a.state.thinkingStatus, "OMP session state must populate read-only thinkingStatus");
	a.send({ type: "set_run_settings", conversationId: a.state.conversationId, autoRetry: false, steeringMode: "all" });
	await a.wait(() => a.state.runSettings?.autoRetry === false && a.state.runSettings?.steeringMode === "all", "run settings sync");
	a.send({ type: "set_cache_warming", mode: "streaming" });
	await a.wait(() => a.state.runSettings?.cacheWarming === "streaming", "cache warming mode sync");
	a.send({ type: "omp_set_todos", conversationId: a.state.conversationId, phases: [{ name: "Verify", tasks: [{ content: "Check delta mode", status: "in_progress" }] }] });
	await a.wait(() => a.state.omp?.activity?.todos?.some(t => t.text === "Check delta mode" && t.status === "in_progress"), "set_todos sync");
	a.send({ type: "omp_goal", conversationId: a.state.conversationId, op: "create", objective: "Verify Phase 3 goal", tokenBudget: 50000 });
	await a.wait(() => a.state.omp?.activity?.goal?.objective === "Verify Phase 3 goal", "goal create");
	a.send({ type: "omp_goal", conversationId: a.state.conversationId, op: "pause" });
	await a.wait(() => a.state.omp?.activity?.goal?.status === "paused", "goal pause");
	a.send({ type: "omp_goal", conversationId: a.state.conversationId, op: "drop" });
	await a.wait(() => a.state.omp?.activity?.goal === null, "goal drop");
	const abortSummaryReq = randomUUID();
	a.send({ type: "tree_abort_summary", conversationId: a.state.conversationId, reqId: abortSummaryReq });
	await a.wait(() => a.events.some(e => e.type === "tree_navigate_result" && e.reqId === abortSummaryReq && e.status === "aborted"), "tree_abort_summary");
	// OMP may answer before its background model-registry refresh lands on a loaded
	// CI host; re-query a few times and report the rows actually returned.
	const pickerRows = [];
	for (let attempt = 0; attempt < 5; attempt++) {
		const pickerReq = randomUUID();
		a.send({ type: "omp_model_picker", conversationId: a.state.conversationId, requestId: pickerReq, query: "" });
		await a.wait(() => a.events.some(e => e.type === "omp_model_picker_result" && e.requestId === pickerReq), "omp_model_picker reply");
		const rows = a.events.find(e => e.type === "omp_model_picker_result" && e.requestId === pickerReq).rows;
		pickerRows.push(rows.map(r => r.provider + "/" + r.id));
		if (rows.some(r => r.id === "mock")) break;
		await sleep(500);
	}
	assert(pickerRows.at(-1).includes("mock/mock"), "omp_model_picker rows: " + JSON.stringify(pickerRows));
	a.send({ type: "omp_activity", conversationId: a.state.conversationId, action: "abort_bash" });
	a.send(request);
	await a.wait(() => a.events.filter(e => e.type === "prompt_result" && e.ok && e.requestId === request.requestId).length >= 2, "deduplication");
	assert.equal(requests.filter(t => t === tag).length, 1);
	assert.equal(b.state.messages.length, 0);
	if (backgroundTool === "bash") await writeFile(join(cwd, "wait-for-result.cjs"), [
		'const fs = require("node:fs");',
		'const deadline = setTimeout(() => process.exit(1), 110000);',
		'const poll = setInterval(() => {',
		'	if (!fs.existsSync("job-result")) return;',
		'	console.log(fs.readFileSync("job-result", "utf8"));',
		'	clearInterval(poll); clearTimeout(deadline);',
		'}, 25);',
	].join("\n"));
	b.send({ type: "prompt", text: backgroundPrompt, requestId: randomUUID() });
	// OMP v19 promotes foreground Bash after 60 s. Keep enough time after promotion
	// for a loaded CI host to observe both phases before releasing the child.
	await b.wait(() => b.state.messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes("Waiting for the job.")), "background yield", 90000);
	await b.wait(() => b.state.omp.activity.pending && b.state.isStreaming, "pending native job after agent yield");
	assert.equal(backgroundCalls, 2);
	if (backgroundTool === "task") await b.wait(() => b.state.omp.activity.agents.some(a => a.id === "Probe"), "running subagent");
	if (backgroundTool === "bash") await writeFile(join(cwd, "job-result"), backgroundOutput);
	releaseJob();
	await b.wait(() => !b.state.isStreaming && b.state.messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes("Received " + backgroundOutput)), "background follow-up settled");
	assert.equal(backgroundCalls, 3, "one user submission should produce one automatic follow-up run");
	assert.equal(b.state.omp.activity.pending, false);
	if (backgroundTool === "task") {
		b.send({ type: "omp_activity", action: "transcript", conversationId: b.state.conversationId, id: "Probe" });
		await b.wait(() => b.events.some(e => e.type === "omp_subagent_transcript" && e.subagentId === "Probe" &&
			e.messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes(backgroundOutput))), "completed subagent transcript");
	}
	const interrupted = { ...request, text: interruptedTag, requestId: randomUUID() };
	a.send(interrupted);
	await a.wait(() => requests.includes(interruptedTag) && a.events.some(e => e.type === "prompt_result" && e.ok && e.requestId === interrupted.requestId), "in-flight request admitted");
	const db = new DatabaseSync(join(data, "omp", "sessions.sqlite"), { readOnly: true });
	try {
		const row = db.prepare("SELECT pid, hostPid FROM sessions WHERE id=? AND owner=? AND phase='rpc'").get(id, "client-a");
		assert.equal(row?.hostPid, harness.child.pid);
		assert(Number.isInteger(row.pid) && row.pid > 0 && row.pid !== harness.child.pid);
		process.kill(row.pid, "SIGKILL");
	} finally { db.close(); }
	await a.wait(() => !a.state.omp.ready && !a.state.isStreaming && !!a.state.errorMessage, "worker crash reported");
	assert(b.state.omp.ready, "the second conversation must retain its worker");
	a.ws.close(); b.ws.close(); await harness.stop();
	harness = await startIsolatedHarness({ env });
	const restored = await connect("client-a");
	assert.equal(restored.state.sessionId, id);
	assert(restored.state.messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes(tag)));
	restored.send(interrupted);
	await restored.wait(() => restored.events.some(e => e.type === "prompt_result" && e.receipt === "accepted" && e.requestId === interrupted.requestId), "recover crashed request receipt");
	assert.equal(requests.filter(t => t === interruptedTag).length, 1, "reconnect or duplicate submission replayed interrupted work");
	restored.send({ type: "query_prompt_receipt", requestId: request.requestId });
	await restored.wait(() => restored.events.some(e => e.type === "prompt_result" && e.requestId === request.requestId && e.receipt === "accepted"), "saved receipt");
	for (const format of ["html", "jsonl"]) {
		const requestId = randomUUID();
		restored.send({ type: "prompt", requestId, text: "/export " + format });
		await restored.wait(() => restored.events.some(e => e.type === "prompt_result" && e.requestId === requestId), "export " + format);
		const exported = restored.events.find(e => e.type === "session_export" && e.format === format);
		assert(exported, JSON.stringify(restored.events.filter(e => e.type === "notice").slice(-2)));
		const url = "http://127.0.0.1:" + harness.port + "/api/session-export?" + new URLSearchParams({ clientId: "client-a", conversationId: id, sessionId: id, token: exported.token });
		const result = await fetch(url); assert.equal(result.status, 200);
		const raw = await result.text();
		const payload = format === "jsonl" ? raw : Buffer.from(raw.match(/id="session-data"[^>]*>([A-Za-z0-9+/=\s]+)</)[1], "base64").toString();
		assert(payload.includes(tag) && payload.includes("[REDACTED]") && !payload.includes(fixtureSecret));
		assert.equal((await fetch(url)).status, 404);
	}
	restored.send({ type: "omp_tui", conversationId: id, action: "open" });
	await restored.wait(() => restored.state.omp?.tui === "active" && restored.events.some(e => e.type === "omp_tui_output"), "official TUI");
	restored.send({ type: "omp_tui", conversationId: id, action: "close" });
	await restored.wait(() => !restored.state.omp?.tui && restored.state.sessionId === id && restored.state.messages.some(m => m.role === "assistant"), "restore RPC after TUI");
	const treeRequest = randomUUID();
	restored.send({ type: "tree_get", conversationId: id, reqId: treeRequest, filter: "all" });
	await restored.wait(() => restored.events.some(e => e.type === "tree" && e.reqId === treeRequest), "tree");
	const node = restored.events.find(e => e.type === "tree" && e.reqId === treeRequest).nodes.find(n => n.kind === "assistant");
	assert(node?.onActivePath, "OMP tree must include the active answer");
	const cloneRequest = randomUUID();
	restored.send({ type: "session_fork", position: "at", conversationId: id, reqId: cloneRequest, entryId: node.id });
	await restored.wait(() => restored.events.some(e => e.type === "tree_navigate_result" && e.reqId === cloneRequest), "fork request");
	assert.equal(restored.events.find(e => e.type === "tree_navigate_result" && e.reqId === cloneRequest).status, "ok", JSON.stringify(restored.events.filter(e => e.type === "tree_navigate_result")));
	const forkId = restored.state.sessionId;
	assert.notEqual(forkId, id); assert(restored.state.messages.some(m => JSON.stringify(m.content).includes(tag)));
	restored.send({ type: "switch_conversation", id });
	await restored.wait(() => restored.state.sessionId === id, "return to parent");
	restored.send({ type: "new_chat" });
	await restored.wait(() => id !== restored.state.sessionId, "new");
	assert.equal(restored.state.messages.length, 0);
	const blankId = restored.state.sessionId, rev = restored.state.rev;
	restored.send({ type: "new_chat" });
	await restored.wait(() => restored.state.rev > rev, "reuse empty conversation");
	assert.equal(restored.state.sessionId, blankId);
	assert.equal(requests.filter(t => t === tag).length, 1);
	const welcome = await connect("library-picker", undefined, true, true);
	assert(welcome.state.wiki);
	assert.equal(await realpath(welcome.state.cwd), await realpath(join(data, "omp", "wiki-welcome")));
	assert.deepEqual(welcome.state.tools.sort(), ["wiki_list_documents","wiki_read","wiki_search","wiki_write"]);
	const configured = await fetch("http://127.0.0.1:" + harness.port + "/api/knowledge-library", {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "configure", cwd }),
	});
	assert.equal(configured.status, 200);
	const wiki = await connect("wiki-window", undefined, true, true);
	assert.equal(wiki.state.wiki, true);
	assert.equal(await realpath(wiki.state.cwd), await realpath(cwd));
	assert.deepEqual(wiki.state.tools.sort(), ["wiki_list_documents","wiki_read","wiki_search","wiki_write"]);
	const wikiHttp = async (action, extra = {}) => {
		const res = await fetch("http://127.0.0.1:" + harness.port + "/api/wiki", { method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ action, clientId: "wiki-window", cwd: wiki.state.cwd, conversationId: wiki.state.conversationId, ...extra }) });
		return { status: res.status, data: await res.json() };
	};
	const first = await wikiHttp("chat-document", { path: "note.md" }); assert.equal(first.status, 200, JSON.stringify(first.data));
	assert.equal((await wikiHttp("chat-document", { path: "../other.md" })).status, 400);
	const wikiText = "workbench-" + randomUUID();
	wiki.send({ type: "prompt", requestId: randomUUID(), text: wikiText });
	await wiki.wait(() => !wiki.state.isStreaming && wiki.state.messages.some(m => JSON.stringify(m.content).includes("streaming " + wikiText)), "Wiki reply");
	assert.equal((await wikiHttp("chat-list")).data[0].documentPath, "note.md");
	assert(!(JSON.stringify(restored.state.messages).includes(wikiText)));

	for (const ws of clients) ws.terminate();
	await harness.stop();
	const emptyHome = join(root, "first-launch");
	writeProfile(emptyHome, { providers: {} });
	harness = await startIsolatedHarness({ env: { ...env, PI_WEB_DATA_DIR: join(root, "fresh-data"), PI_WEB_OMP_HOME: emptyHome } });
	const fresh = await connect("first-launch", undefined, false);
	const key = "fixture-" + randomUUID();
	fresh.send({ type: "omp_configure_model", conversationId: fresh.state.conversationId, provider: "custom", api: "openai-completions",
		baseUrl: "http://127.0.0.1:" + port + "/v1", modelId: "mock", apiKey: key });
	await fresh.wait(() => fresh.state.omp?.ready && fresh.state.model?.id === "mock" && fresh.state.model?.provider === "custom", "configure first model");
	assert((await readFile(join(emptyHome, ".omp", "agent", "models.yml"), "utf8")).includes(key));
	assert(!JSON.stringify(fresh.events).includes(key));
	const firstTurn = "workbench-" + randomUUID();
	fresh.send({ type: "prompt", text: firstTurn, requestId: randomUUID() });
	await fresh.wait(() => !fresh.state.isStreaming && fresh.state.messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes(firstTurn)), "first configured reply");
	assert.equal(requests.filter(t => t === interruptedTag).length, 1, "interrupted work replayed after recovery");
	console.log("PASS OMP WebSocket streaming, native " + backgroundTool + " background wake and settle, isolation, receipts, worker crash recovery without replay, native exports, TUI, tree/fork, Wiki and first-launch model setup");
} finally {
	releaseJob();
	for (const ws of clients) ws.terminate();
	await harness?.stop();
	model.closeAllConnections();
	await new Promise(r => model.close(r));
	await removeOmpFixture(root, [home, join(data, "omp", "profiles", "wiki"), join(root, "first-launch")], cachedOmp(cache));
}
