#!/usr/bin/env node
// Opt-in paid model evaluation; never included in the zero-token smoke suite.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { discoverModels } from "../dist/server/model-sources.js";
import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
import { listenIsolated, startIsolatedHarness } from "../tests/lib/isolated-server.mjs";

const args = process.argv.slice(2);
if (!args.includes("--allow-paid")) throw Error("Requires explicit paid-call authorization and --allow-paid");
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const modelId = option("--model", "kimi-k3.1-pro");
const connection = discoverModels().connections.find(c => c.id === modelId);
if (!connection || connection.api !== "anthropic-messages") throw Error("Select a configured Anthropic-compatible model");
const out = resolve(option("--out", `.scratch/background-yield/${new Date().toISOString().replace(/[:.]/g, "-")}`));
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "pi-yield-live-"));
const work = join(root, "work"), agent = join(root, "agent"), data = join(root, "data"), home = join(root, "home");
for (const dir of [work, agent, data, home]) mkdirSync(dir);
const maxRequests = 10, deadlineMs = 240_000, requests = [], transitions = [];
const payload = `yield-${randomBytes(8).toString("hex")}`;
writeFileSync(join(work, "prepare.cjs"), `setTimeout(() => { require('fs').writeFileSync('input.txt', ${JSON.stringify(payload)}); console.log('input.txt ready'); }, 60000);\n`);
let harness, ws, state, idleAt, settled = false, failure, trace;
const startedAt = Date.now();
// A loopback relay enforces a hard paid-request count without altering model prompts.
// Credentials and request bodies are never logged or included in reports.
const relay = createServer(async (req, res) => {
	const controller = new AbortController();
	res.on("close", () => { if (!res.writableFinished) controller.abort(); });
	try {
		let body = "";
		for await (const part of req) body += part;
		if (requests.length >= maxRequests || Date.now() - startedAt >= deadlineMs) {
			res.writeHead(429, { "content-type": "application/json" });
			res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Evaluation budget reached" } }));
			return;
		}
		const parsed = JSON.parse(body);
		const system = JSON.stringify(parsed.system ?? "");
		const entry = { at: Date.now(), model: parsed.model, systemHash: createHash("sha256").update(system).digest("hex"), yieldRulePresent: system.includes("Yield on Background Tasks") };
		requests.push(entry);
		const headers = { ...req.headers }; delete headers.host; delete headers["content-length"]; delete headers.connection;
		const base = new URL(connection.baseUrl);
		const incoming = new URL(req.url, "http://localhost");
		base.pathname = base.pathname.replace(/\/$/, "") + incoming.pathname;
		for (const [key, value] of incoming.searchParams) base.searchParams.set(key, value);
		const response = await fetch(base, { method: req.method, headers, body, signal: controller.signal });
		entry.status = response.status;
		res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
		Readable.fromWeb(response.body).pipe(res);
	} catch {
		if (!res.headersSent) res.writeHead(502);
		res.end("Evaluation relay failed");
	}
});
const prompt = "请执行 node prepare.cjs，作为顶层 bash 工具调用，设置 background: true、timeout: 120。它会生成 input.txt。拿到文件内容后，将其转成大写写入 final.txt，最后报告最终内容。";
const report = { model: modelId, api: connection.api, createdAt: new Date(startedAt).toISOString(), maxRequests, deadlineMs, prompt, sourceHash: createHash("sha256").update(readFileSync("server/background-bash.ts")).digest("hex") };
try {
	const port = await listenIsolated(relay);
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { "yield-eval": {
		api: connection.api, baseUrl: `http://127.0.0.1:${port}`, apiKey: connection.key,
		headers: connection.headers, authHeader: connection.authHeader, compat: connection.providerCompat,
		models: [{ id: modelId, reasoning: connection.reasoning, input: connection.input, contextWindow: connection.contextWindow, maxTokens: connection.maxTokens, compat: connection.compat }],
	} } }), { mode: 0o600 });
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "yield-eval", defaultModel: modelId, cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false } }));
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: work, PI_WEB_DATA_DIR: data, PI_CODING_AGENT_DIR: agent, HOME: home, USERPROFILE: home, PI_WEB_TOKEN: "" } });
	ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	await new Promise((yes, no) => { ws.once("open", yes); ws.once("error", no); });
	ws.on("message", raw => {
		const message = JSON.parse(raw);
		if (message.type === "snapshot") state = message.state;
		if (message.type === "snapshot_delta" && state) state = { ...state, ...message.state, messages: [...state.messages, ...(message.appended ?? [])] };
		if (message.type === "trace_result") trace = message.trace;
		if (!state) return;
		const task = state.backgroundCommands?.[0];
		const current = { streaming: state.isStreaming, task: task?.state ?? null };
		if (JSON.stringify(transitions.at(-1)?.state) !== JSON.stringify(current)) {
			transitions.push({ at: Date.now(), state: current });
			console.log(JSON.stringify({ elapsedMs: Date.now() - startedAt, ...current, requests: requests.length }));
		}
		if (task?.state === "background" && !state.isStreaming) idleAt ??= Date.now();
		settled = !!task?.endedAt && !state.isStreaming && existsSync(join(work, "final.txt"));
	});
	const send = value => ws.send(JSON.stringify(value));
	const wait = async check => {
		while (!check()) {
			if (Date.now() - startedAt >= deadlineMs) throw Error("Evaluation deadline exceeded");
			if (harness.child.exitCode !== null) throw Error("Evaluation harness exited");
			await delay(50);
		}
	};
	send({ type: "hello", clientId: "background-yield-live", protocolVersion: PROTOCOL_VERSION });
	await wait(() => state?.model?.id === modelId && !state.tree?.verifying);
	report.thinkingLevel = state.thinkingLevel;
	send({ type: "prompt", text: prompt, requestId: "yield-live" });
	await wait(() => settled);
	// Observe an additional quiet window to detect duplicate completion-triggered turns.
	await delay(1500);
	send({ type: "trace_get", reqId: "yield-live-trace", conversationId: state.conversationId });
	await wait(() => trace);
	const entries = readFileSync(state.sessionFile, "utf8").trim().split("\n").map(line => JSON.parse(line));
	const task = state.backgroundCommands[0];
	const toolCalls = entries.filter(e => e.type === "message" && e.message.role === "assistant").flatMap(e => e.message.content.filter(c => c.type === "toolCall").map(c => ({ at: e.message.timestamp, name: c.name, id: c.id, args: c.arguments })));
	const notifications = entries.filter(e => e.type === "custom_message" && e.customType === "background-results").flatMap(e => JSON.parse(e.content)).filter(t => t.id === task.id);
	const originalUser = entries.find(e => e.type === "message" && e.message.role === "user");
	const usage = entries.filter(e => e.type === "message" && e.message.role === "assistant").reduce((sum, e) => {
		for (const k of Object.keys(sum)) sum[k] += e.message.usage?.[k] ?? 0;
		return sum;
	}, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	Object.assign(report, {
		idleAfterReceiptMs: idleAt === undefined ? null : idleAt - task.detachedAt,
		idleWaitingMs: idleAt === undefined ? null : task.endedAt - idleAt,
		waitingModelRequests: idleAt === undefined ? null : requests.filter(r => r.at > idleAt && r.at < task.endedAt).length,
		// This fixture has no independent work: any additional tool before readiness is waiting.
		pureWaitToolCalls: toolCalls.filter(t => t.id !== task.id && t.at >= task.detachedAt && t.at < task.endedAt).length,
		completionNotifications: notifications.length,
		automaticContinuationRuns: trace.runs.length - 1,
		originalTaskCompleted: readFileSync(join(work, "final.txt"), "utf8").trim() === payload.toUpperCase() && statSync(join(work, "final.txt")).mtimeMs >= task.endedAt,
		originPreserved: notifications[0]?.originatingUserEntryId === originalUser.id,
		requests, transitions, toolCalls, usage,
	});
	writeFileSync(join(out, "trace.json"), JSON.stringify(trace, null, 2));
	writeFileSync(join(out, "session.jsonl"), readFileSync(state.sessionFile));
	assert(idleAt !== undefined && idleAt < task.endedAt, "model must yield before background completion");
	assert.equal(report.waitingModelRequests, 0);
	assert.equal(report.pureWaitToolCalls, 0);
	assert.equal(report.completionNotifications, 1);
	assert.equal(report.automaticContinuationRuns, 1);
	assert(report.originPreserved && report.originalTaskCompleted);
	assert(requests.every(r => r.yieldRulePresent && r.status === 200));
	assert(trace.coverage.trace_coverage === 1, "request measurements must be complete");
	report.passed = true;
} catch (error) {
	failure = error;
	Object.assign(report, { passed: false, error: error.message, requests, transitions });
	if (state?.sessionFile && existsSync(state.sessionFile)) writeFileSync(join(out, "session.jsonl"), readFileSync(state.sessionFile));
} finally {
	if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "abort" }));
	ws?.terminate();
	await harness?.stop();
	relay.closeAllConnections();
	if (relay.listening) await new Promise(resolve => relay.close(resolve));
	rmSync(root, { recursive: true, force: true });
	writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
}
console.log(`${report.passed ? "PASS" : "FAIL"} real model yield evaluation: ${out}/report.json`);
if (failure) process.exitCode = 1;
