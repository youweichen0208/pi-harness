import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachAutomaticThinking, thinkingStatus, thinkingCapability } from "../dist/server/automatic-thinking.js";
import { completePlaygroundRestatement, playgroundPrompt } from "../dist/server/playground-chat.js";
import { ExecutionTraceSession } from "../dist/server/execution-trace.js";
import { setThinkingMode } from "../dist/server/thinking-settings.js";
import { thinkingEntry } from "../dist/server/thinking-request.js";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { requestSession } from "./lib/request-source-session.mjs";
import { scrubHostEnv } from "./lib/test-env.mjs";

scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-thinking-policy-"));
const requests = [],
	events = [];
const blocked = Promise.withResolvers();
let response = "normal",
	upgrade = false,
	selected = "low",
	session;
const reply = createServer(async (req, res) => {
	let raw = "";
	for await (const part of req) raw += part;
	const body = JSON.parse(raw);
	const classification = JSON.stringify(body.messages[0]).includes("Choose the least reasoning effort");
	requests.push({ classification, body });
	if (classification && response === "stop") {
		blocked.resolve({ closed: once(res, "close", { signal: AbortSignal.timeout(3000) }) });
		return;
	}
	if (!classification && response === "retry-after-settings-change") {
		response = "normal";
		setThinkingMode(root, "high");
		res.writeHead(503, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: { message: "Temporary service unavailable" } }));
		return;
	}
	if (classification && response === "timeout") return;
	const call = !classification && upgrade;
	if (call) upgrade = false;
	res.writeHead(200, { "content-type": "text/event-stream" });
	const delta = call
		? {
				tool_calls: [
					{
						index: 0,
						id: "upgrade",
						type: "function",
						function: {
							name: "request_thinking_upgrade",
							arguments: JSON.stringify({ level: "high", reason: "New complexity" }),
						},
					},
				],
			}
		: {
				content: classification
					? response === "invalid"
						? "unknown"
						: JSON.stringify({ level: selected, reason: "analysis" })
					: "done",
			};
	for (const item of [
		{ delta, finish_reason: null },
		{ delta: {}, finish_reason: call ? "tool_calls" : "stop" },
	])
		res.write(
			`data: ${JSON.stringify({ id: "local", choices: [{ index: 0, ...item }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })}\n\n`,
		);
	res.end("data: [DONE]\n\n");
});
try {
	const port = await listenIsolated(reply);
	const f = await requestSession(
		root,
		{
			baseUrl: `http://127.0.0.1:${port}`,
			reasoning: true,
			thinkingLevelMap: { off: "none" },
			compat: { supportsReasoningEffort: true },
		},
		{ baseline: true, tools: [] },
	);
	session = f.session;
	const trace = new ExecutionTraceSession(session.sessionId);
	session.subscribe((e) => {
		events.push(e.type);
		trace.observe(e, "fixture");
	});
	attachAutomaticThinking(session, { dataDir: root, trace, permitted: () => true, timeoutMs: 250 });
	assert.equal(thinkingStatus(session).mode, "auto");
	await session.prompt('Return exactly: "a complete answer"');
	assert.deepEqual(
		requests.map((r) => r.classification),
		[false],
	);
	assert.equal(session.messages.at(-1).thinkingLevel, "off");
	assert.equal(requests[0].body.reasoning_effort, "none");
	assert(!thinkingCapability({ ...session.model, thinkingLevelMap: undefined }).levels.includes("off"));
	requests.length = 0;
	upgrade = true;
	await session.prompt("File list is complete: A, B. Analyze compatibility risks.");
	assert.deepEqual(
		requests.map((r) => r.classification),
		[true, false, false],
	);
	assert(!requests[0].body.tools?.length);
	assert.equal(requests[0].body.max_tokens ?? requests[0].body.max_completion_tokens, 1024);
	assert.equal(requests[1].body.reasoning_effort, "low");
	assert.deepEqual(
		requests[1].body.tools.map((t) => t.function.name),
		["request_thinking_upgrade"],
	);
	assert.equal(requests[2].body.reasoning_effort, "high");
	assert(!requests[2].body.tools?.length);
	assert.equal(events.filter((e) => e === "agent_start").length, 2);
	assert.equal(events.filter((e) => e === "tool_execution_start").length, 1);
	const record = f.sm
		.getBranch()
		.filter((e) => e.customType === thinkingEntry)
		.at(-1);
	assert.equal(record.data.upgraded, true);
	assert.equal(JSON.stringify(record).includes("analysis"), false);
	const classification = trace
		.report()
		.runs.flatMap((r) => r.requests)
		.find((r) => r.purpose === "thinking-classification");
	assert.equal(classification.usage.source, "native_classification");
	assert.equal(classification.usage.input, 10);
	assert.equal(classification.classificationReason, "analysis");
	for (response of ["invalid", "timeout"]) {
		requests.length = 0;
		await session.prompt(response);
		assert.deepEqual(
			requests.map((r) => r.classification),
			[true, false],
		);
		assert.equal(requests.at(-1).body.reasoning_effort, "medium");
	}
	response = "stop";
	requests.length = 0;
	const stopping = session.prompt("Cancel this classifier");
	const { closed } = await blocked.promise;
	await session.abort();
	await Promise.all([closed, stopping]);
	assert.deepEqual(
		requests.map((r) => r.classification),
		[true],
	);
	assert(
		trace
			.report()
			.runs.flatMap((r) => r.requests)
			.some((r) => r.classificationReason === "cancelled"),
	);
	response = "normal";
	requests.length = 0;
	setThinkingMode(root, "high");
	await session.prompt("fixed task");
	assert.deepEqual(
		requests.map((r) => r.classification),
		[false],
	);
	assert.equal(requests[0].body.reasoning_effort, "high");
	assert(!requests[0].body.tools?.length);
	setThinkingMode(root, "auto");
	const frozen = {
		code: "print(1)",
		parameters: "",
		output: "1",
		runVersion: "run-1",
		stale: false,
		truncated: false,
		partial: false,
	};
	const request = playgroundPrompt("Repeat the complete run output verbatim.", frozen);
	assert(completePlaygroundRestatement(request, frozen));
	assert(!completePlaygroundRestatement(playgroundPrompt("Analyze compatibility risks", frozen), frozen));
	assert(!completePlaygroundRestatement(request, { ...frozen, output: "2" }));
	for (const flag of ["stale", "partial", "truncated"])
		assert(!completePlaygroundRestatement(request, { ...frozen, [flag]: true }));
	const raw = { ...session.model, reasoning: false };
	assert.equal(thinkingCapability(raw), undefined);
	assert.equal(
		thinkingCapability({ ...raw, reasoning: true, api: "anthropic-messages", compat: { forceAdaptiveThinking: true } })
			.adaptive,
		true,
	);
	assert.equal(
		thinkingCapability({
			...raw,
			reasoning: true,
			api: "anthropic-messages",
			thinkingLevelMap: { off: null, minimal: null, low: null, high: null },
		}).levels.join(),
		"medium",
	);
	assert.equal(thinkingCapability({ ...session.model, api: "unverified-adapter" }), undefined);
	const fresh = await requestSession(join(root, "unqualified"), session.model, { baseline: true, tools: [] });
	try {
		attachAutomaticThinking(fresh.session, { dataDir: root });
		fresh.settings.applyOverrides({
			retry: { enabled: true, maxRetries: 1, baseDelayMs: 5, provider: { maxRetries: 0 } },
		});
		fresh.session.setThinkingLevel("low", { persist: false });
		requests.length = 0;
		response = "retry-after-settings-change";
		await fresh.session.prompt("Retry with the original settings");
		await fresh.session.prompt("Use the new service setting");
		assert.deepEqual(
			requests.map((r) => r.body.reasoning_effort),
			["low", "low", "high"],
		);
	} finally {
		fresh.session.dispose();
	}
	console.log(
		"PASS exact copy, risk analysis, classifier isolation, one real upgrade, usage trace, timeout, invalid response and fixed mode",
	);
} finally {
	session?.dispose();
	reply.closeAllConnections();
	await new Promise((resolve) => reply.close(resolve));
	rmSync(root, { recursive: true, force: true });
}
