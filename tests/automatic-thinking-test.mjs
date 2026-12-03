// Observe actual Anthropic requests and native JSONL from an isolated SDK session.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { attachAutomaticThinking } from "../dist/server/automatic-thinking.js";
import { installRequestThinking, thinkingEntry } from "../dist/server/thinking-request.js";
import { requestSession } from "./lib/request-source-session.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { scrubHostEnv, testEnv } from "./lib/test-env.mjs";

scrubHostEnv();
let executions = 0;
async function open(root, baseUrl, manager) {
	const config = {
		id: "alpha",
		baseUrl,
		api: "anthropic-messages",
		reasoning: true,
		compat: { forceAdaptiveThinking: true },
	};
	const { session, sm, settings } = await requestSession(root, config, {
		manager,
		baseline: true,
		tools: ["count_once"],
		factories: [
			{
				name: "counter",
				factory(pi) {
					pi.registerTool({
						name: "count_once",
						label: "Count",
						description: "Count one operation",
						parameters: Type.Object({}),
						async execute() {
							executions++;
							return { content: [{ type: "text", text: "counted" }], details: {} };
						},
					});
				},
			},
		],
	});
	installRequestThinking(session, {
		enabled: () => true,
		async select(model, batch, _native, signal) {
			const answer = await session.modelRuntime.completeSimple(
				model,
				{ messages: [{ role: "user", content: batch.text, timestamp: 1 }] },
				{ maxTokens: 1024, maxRetries: 0, signal },
			);
			signal?.throwIfAborted();
			const level = answer.content[0]?.text;
			assert(["off", "high"].includes(level), answer.errorMessage ?? JSON.stringify(answer.content));
			return { level, path: "classifier" };
		},
		reroute: (_model, _previous, native) => ({ level: native, path: "native" }),
	});
	return { session, sm, settings };
}

const background = (session) =>
	session.sendCustomMessage(
		{ customType: "background-results", content: "A previously started operation finished", display: false },
		{ triggerTurn: true },
	);

if (process.argv[2] === "--reopen") {
	const [, , , root, url, file] = process.argv;
	const { session } = await open(root, url, SessionManager.open(file));
	try {
		await background(session);
		assert.equal(session.messages.at(-1).thinkingLevel, "high");
		assert.equal(executions, 0);
	} finally {
		session.dispose();
	}
} else {
	await run();
}

async function run() {
	const root = mkdtempSync(join(tmpdir(), "pi-auto-thinking-"));
	const wire = [];
	const replies = [];
	const unexpected = [];
	function expect(classification, action) {
		const arrived = Promise.withResolvers();
		arrived.promise.catch(() => {}); // Most steps only assert arrival via the final wire log.
		replies.push({ classification, action, arrived });
		return arrived.promise;
	}
	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		const classification = body.max_tokens === 1024;
		wire.push({ body, classification, credential: req.headers["x-api-key"] });
		const step = replies.shift();
		if (!step || step.classification !== classification) {
			unexpected.push({ classification, model: body.model });
			res.writeHead(400).end();
			return;
		}
		step.arrived.resolve({ res, body });
		let answer = typeof step.action === "string" ? step.action : await step.action(res);
		if (res.destroyed) return;
		if (answer === "retry") {
			res
				.writeHead(503, { "content-type": "application/json", "retry-after": "0" })
				.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Server overloaded" } }));
			return;
		}
		res.writeHead(200, { "content-type": "text/event-stream" });
		const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
		emit("message_start", {
			message: {
				id: "msg",
				type: "message",
				role: "assistant",
				model: body.model,
				content: [],
				usage: { input_tokens: 10, output_tokens: 0 },
			},
		});
		const tool = answer === "tool";
		if (tool) {
			emit("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
			emit("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "working" } });
			emit("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "signed-fixture" } });
			emit("content_block_stop", { index: 0 });
		}
		const index = tool ? 1 : 0;
		emit("content_block_start", {
			index,
			content_block: tool
				? { type: "tool_use", id: "count", name: "count_once", input: {} }
				: { type: "text", text: "" },
		});
		emit("content_block_delta", {
			index,
			delta: tool ? { type: "input_json_delta", partial_json: "{}" } : { type: "text_delta", text: answer },
		});
		emit("content_block_stop", { index });
		emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
		emit("message_stop", {});
		res.end();
	});
	const port = await listenIsolated(server);
	const baseUrl = `http://127.0.0.1:${port}`;
	let session;
	let restartChild;
	const timer = setTimeout(() => {
		for (const step of replies) step.arrived.reject(new Error("Loopback request timed out"));
		server.closeAllConnections();
		restartChild?.kill();
		void session?.abort();
	}, 30000);
	try {
		const f = await open(root, baseUrl);
		session = f.session;
		const { sm, settings } = f;
		assert.equal(session.thinkingLevel, "medium");
		const preferences = [settings.getDefaultThinkingLevel(), settings.getAllModelThinkingLevels()];
		const initial = sm.getBranch().filter((e) => e.type === "thinking_level_change").length;
		const events = [];
		session.subscribe((event) => events.push(event.type));
		const gate = Promise.withResolvers();
		const waiting = expect(true, () => gate.promise);
		const stopped = session.prompt("stop while deciding");
		const { res } = await waiting;
		const closed = once(res, "close");
		await session.abort();
		await closed;
		gate.resolve("off");
		await stopped;
		assert.equal(wire.length, 1);
		assert.equal(sm.getBranch().filter((e) => e.customType === thinkingEntry).length, 0);
		console.log("PASS stop reached HTTP transport; one classification and zero business requests");

		session.setFollowUpMode("all");
		expect(true, "off");
		const release = Promise.withResolvers();
		const busy = expect(false, () => release.promise);
		const run = session.prompt("request A");
		await busy;
		await session.followUp("withdraw me");
		assert.deepEqual(session.clearQueue().followUp, ["withdraw me"]);
		await session.followUp("first part");
		await session.followUp("second part");
		assert.equal(wire.length, 3);
		const batch = expect(true, "high");
		expect(false, "tool");
		expect(false, "done");
		release.resolve("done");
		await run;
		assert.match(JSON.stringify((await batch).body.messages), /first part.*second part/s);
		assert.doesNotMatch(JSON.stringify((await batch).body.messages), /withdraw me|request A/);
		assert.equal(wire[2].body.thinking.type, "disabled");
		assert.equal(executions, 1);
		for (const r of wire.slice(-2)) {
			assert.equal(r.body.thinking.type, "adaptive");
			assert.equal(r.body.output_config.effort, "high");
		}
		assert.match(JSON.stringify(wire.at(-1).body.messages), /signed-fixture/);
		assert.deepEqual(
			sm
				.getBranch()
				.filter((e) => e.type === "message" && e.message.role === "assistant")
				.slice(-2)
				.map((e) => e.message.thinkingLevel),
			["high", "high"],
		);
		assert(wire.filter((r) => r.classification).every((r) => !r.body.tools?.length));
		const branchPoint = sm.getLeafId();
		console.log("PASS withdrawal, merged consumption, one tool execution, signed replay, wire and persisted efforts");

		expect(true, "off");
		expect(false, "done");
		await session.prompt("request B " + "fixture context ".repeat(600));
		expect(false, "done");
		await background(session);
		assert.equal(wire.at(-1).body.thinking.type, "disabled");
		expect(false, "compact summary");
		await session.compact();
		assert(sm.getBranch().some((e) => e.type === "compaction"));
		expect(false, "done");
		await background(session);
		assert.equal(wire.at(-1).body.thinking.type, "disabled");
		await session.navigateTree(branchPoint, { summarize: false });
		expect(false, "done");
		await background(session);
		assert.equal(wire.at(-1).body.output_config.effort, "high");
		const file = sm.getSessionFile();
		expect(false, "done");
		const child = (restartChild = spawn(
			process.execPath,
			[fileURLToPath(import.meta.url), "--reopen", root, baseUrl, file],
			{ env: testEnv(), stdio: "inherit" },
		));
		assert.equal((await once(child, "exit"))[0], 0);
		restartChild = undefined;
		assert.equal(wire.at(-1).body.output_config.effort, "high");
		assert.equal(executions, 1);
		console.log("PASS late background delivery, compaction, navigation and fresh-process recovery");

		expect(true, "high");
		const toolGate = Promise.withResolvers();
		const toolRequest = expect(false, () => toolGate.promise);
		const steering = session.prompt("Use a tool");
		await toolRequest;
		await session.steer("New steering during the tool loop");
		expect(true, "off");
		expect(false, "done");
		toolGate.resolve("tool");
		await steering;
		assert.equal(wire.at(-1).body.output_config.effort, "high");
		const pinned = sm.getBranch().findLast((e) => e.customType === thinkingEntry).data;
		assert.equal(pinned.level, "off");
		assert.equal(pinned.sentLevel, "high");
		console.log("PASS newly consumed steering preserves the Anthropic tool loop configuration");

		const runtime = session.modelRuntime;
		runtime.registerProvider("alternate", {
			api: "anthropic-messages",
			baseUrl,
			apiKey: "alternate",
			models: [
				{
					id: "beta",
					name: "Beta",
					reasoning: false,
					input: ["text"],
					contextWindow: 64000,
					maxTokens: 2048,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				},
			],
		});
		let switchModel = false;
		const reasons = [];
		runtime.registerVirtualModel({
			provider: "fixture",
			id: "router",
			name: "Router",
			thinkingLevels: ["off", "medium", "high"],
			route(request) {
				reasons.push(request.reason);
				const model =
					switchModel && request.reason === "retry"
						? runtime.getModel("alternate", "beta")
						: runtime.getModel("fixture", "alpha");
				return { model, thinkingLevel: model.reasoning ? "medium" : "off" };
			},
		});
		await session.setModel(runtime.getModel("fixture", "router"), { persist: false });
		settings.applyOverrides({ retry: { enabled: true, maxRetries: 1, baseDelayMs: 10, provider: { maxRetries: 0 } } });
		for (switchModel of [false, true]) {
			const start = wire.length;
			expect(true, "high");
			expect(false, async () => {
				await runtime.setRuntimeApiKey("fixture", "rotated-fixture");
				return "retry";
			});
			expect(false, "done");
			await session.prompt("exercise native retry");
			assert.deepEqual(reasons.slice(-2), ["user", "retry"]);
			assert.deepEqual(
				wire.slice(start).map((r) => r.classification),
				[true, false, false],
			);
			assert.equal(wire[start + 1].body.model, "alpha");
			assert.equal(wire[start + 1].body.output_config.effort, "high");
			assert.equal(wire[start + 2].body.model, switchModel ? "beta" : "alpha");
			if (switchModel) assert.equal(wire.at(-1).body.thinking, undefined);
			else {
				assert.equal(wire.at(-1).body.output_config.effort, "high");
				assert.notEqual(wire[start + 1].credential, wire[start + 2].credential);
			}
		}
		assert.equal(session.thinkingLevel, "medium");
		assert.deepEqual([settings.getDefaultThinkingLevel(), settings.getAllModelThinkingLevels()], preferences);
		const entries = readFileSync(file, "utf8")
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.equal(entries.filter((e) => e.type === "thinking_level_change").length, initial);
		assert.equal(entries.filter((e) => e.type === "message" && e.message.role === "toolResult").length, 2);
		assert.equal(events.filter((e) => e === "tool_execution_start").length, 2);
		assert.deepEqual(unexpected, []);
		assert.equal(replies.length, 0);
		console.log(
			"PASS native retry, credential rotation, physical reroute and zero policy thinking_level_change entries",
		);
		for (const path of ["adaptive", "single"]) {
			const fresh = await requestSession(
				join(root, path),
				{
					baseUrl,
					api: "anthropic-messages",
					reasoning: true,
					compat: { forceAdaptiveThinking: path === "adaptive" },
					thinkingLevelMap: path === "single" ? { off: null, minimal: null, low: null, high: null } : undefined,
				},
				{ baseline: true, tools: [] },
			);
			try {
				attachAutomaticThinking(fresh.session, { permitted: () => true });
				const before = wire.length;
				expect(false, "done");
				await fresh.session.prompt("Analyze the compatibility of this interface.");
				assert.equal(wire.length, before + 1);
				assert.equal(wire.at(-1).body.thinking.type, path === "adaptive" ? "adaptive" : "enabled");
				assert.equal(fresh.sm.getBranch().findLast((e) => e.customType === thinkingEntry)?.data.path, path);
				assert.equal(fresh.session.messages.at(-1).thinkingLevel, "medium");
			} finally {
				fresh.session.dispose();
			}
		}
		console.log("PASS native adaptive and single-level paths each send one business request");
	} finally {
		clearTimeout(timer);
		session?.dispose();
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
		rmSync(root, { recursive: true, force: true });
	}
}
