import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { scrubHostEnv } from "./lib/test-env.mjs";
scrubHostEnv();
const { PROTOCOL_VERSION } = await import("../dist/server/protocol-version.js");
const root = mkdtempSync(join(tmpdir(), "pi-context-edit-"));
const cwd = join(root, "work"), agentDir = join(root, "agent"), data = join(root, "data");
for (const dir of [cwd, agentDir, data]) mkdirSync(dir);
writeFileSync(join(cwd, "case.txt"), 'selected = "external-value"\nuntouched = true\n');
const requests = [];
let fixtureError;
const mock = createServer((req, res) => {
	void (async () => {
		let body = ""; for await (const chunk of req) body += chunk;
		const request = JSON.parse(body); requests.push(request);
		const index = requests.length;
		if (index === 2) {
			const result = request.messages.filter(m => m.role === "tool").at(-1);
			assert.match(JSON.stringify(result), /external-value/);
			assert.match(JSON.stringify(result), /Candidate at line 1/);
			assert.equal(readFileSync(join(cwd, "case.txt"), "utf8"), 'selected = "external-value"\nuntouched = true\n');
		}
		assert(index <= 4, "unexpected provider request");
		res.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: `mock-${index}`, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], ...(finish_reason ? { usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 } } : {}) })}\n\n`);
		chunk({ role: "assistant", content: "" });
		if (index < 3) {
			chunk({ tool_calls: [{ index: 0, id: `edit-${index}`, type: "function", function: { name: "edit", arguments: JSON.stringify({ path: "case.txt", edits: [{ oldText: `selected = "${index === 1 ? "old-value" : "external-value"}"`, newText: 'selected = "new-value"' }] }) } }] });
			chunk({}, "tool_calls");
		} else { chunk({ content: "EDIT_DONE" }); chunk({}, "stop"); }
		res.end("data: [DONE]\n\n");
	})().catch(error => { fixtureError = error; res.destroy(); });
});
let harness, ws;
try {
	const port = await listenIsolated(mock);
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${port}`, apiKey: "fake", models: [{ id: "fixture", input: ["text"], contextWindow: 1000000, maxTokens: 4096 }] } } }));
	const settings = JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture", defaultTools: ["read", "edit"], retry: { enabled: false }, compaction: { enabled: false } });
	writeFileSync(join(agentDir, "settings.json"), settings);
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data, PI_CODING_AGENT_DIR: agentDir } });
	ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
	const received = []; let state;
	ws.on("message", raw => {
		const message = JSON.parse(raw); received.push(message);
		if (message.type === "snapshot") state = message.state;
		if (message.type === "snapshot_delta" && state && state.rev === message.baseRev) state = { ...state, ...message.state, messages: [...state.messages, ...(message.appended ?? [])] };
	});
	const send = message => ws.send(JSON.stringify(message));
	const wait = async predicate => {
		const end = Date.now() + 20000;
		while (!predicate()) { if (fixtureError) throw fixtureError; if (Date.now() > end) throw Error(`Fixture timeout: ${state?.errorMessage ?? ""}; requests=${requests.length}`); await sleep(20); }
	};
	send({ type: "hello", clientId: "context-edit", protocolVersion: PROTOCOL_VERSION });
	await wait(() => state?.model?.id === "fixture");
	send({ type: "prompt", requestId: "edit", text: "Apply the controlled edit and correct any stale match using its diagnostics." });
	await wait(() => !state.isStreaming && state.messages.some(m => m.role === "assistant" && m.content?.some(c => c.text === "EDIT_DONE")));
	assert.equal(requests.length, 3);
	assert.equal(readFileSync(join(cwd, "case.txt"), "utf8"), 'selected = "new-value"\nuntouched = true\n');
	send({ type: "trace_get", reqId: "edit-trace", conversationId: state.conversationId });
	await wait(() => received.some(m => m.type === "trace_result" && m.reqId === "edit-trace"));
	const tools = received.find(m => m.type === "trace_result" && m.reqId === "edit-trace").trace.runs.flatMap(r => r.tools);
	assert.deepEqual(tools.filter(t => t.isError).map(t => t.failureCategory), ["exact_match"]);
	const oversized = "oversized input ".repeat(40000);
	send({ type: "prompt", requestId: "oversized", text: oversized });
	await wait(() => requests.length === 4 && !state.isStreaming);
	assert(!JSON.stringify(state.messages).includes("request was not sent"));
	assert(JSON.stringify(requests[3]).includes(oversized), "large input reaches provider without truncation");
	assert(readFileSync(state.sessionFile, "utf8").includes(oversized), "oversized original is retained, never silently truncated");
	assert.equal(readFileSync(join(agentDir, "settings.json"), "utf8"), settings);
	console.log("PASS native edit diagnostic recovery, accurate failure category, large context delivery and unchanged native settings/history");
} finally {
	ws?.terminate(); await harness?.stop(); mock.closeAllConnections();
	if (mock.listening) await new Promise(resolve => mock.close(resolve));
	rmSync(root, { recursive: true, force: true });
}
