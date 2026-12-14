// node --import tsx tests/omp-binary-test.mjs [path/to/omp] [--claude-settings] [--max-requests=6]
// Reads real credentials only when explicitly requested. Test workspaces contain synthetic data.
import { removeOmpFixture } from "./lib/remove-omp-fixture.mjs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { boundedModelRelay } from "./lib/bounded-model-relay.mjs";
import { claudeModel, requestLimit } from "./lib/omp-options.mjs";
import { writeProfile } from "./lib/omp-profile.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";
import "../server/patch-node-pty.ts";
import pty from "node-pty";
import { acquireSessionOwnership } from "../server/omp/ownership.ts";
import { openOmpSession } from "../server/omp/session.ts";
import { ensureOmp } from "../runtime/ensure-omp.mjs";
import lock from "../runtime/omp-runtime.lock.json" with { type: "json" };

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
	"claude-settings": { type: "boolean" }, "max-requests": { type: "string" },
} });
if (positionals.length > 1) throw Error("Expected at most one binary path");
const [pathArg] = positionals;
const live = !!values["claude-settings"];
const maxRequests = requestLimit(values["max-requests"] ?? (live ? "6" : "60"));
const credentials = live ? await claudeModel() : undefined;
const executable = pathArg ? resolve(pathArg) : await ensureOmp(process.env.HARNESS_TEST_OMP_CACHE ?? join(tmpdir(), "pi-harness-test-omp"));
const hash = createHash("sha256");
for await (const bytes of createReadStream(executable)) hash.update(bytes);
assert.ok(Object.values(lock.platforms).some(a => a.sha256 === hash.copy().digest("hex")), "Expected the locked release binary");
const root = await mkdtemp(join(tmpdir(), "omp-contract-"));
const agent = join(root, ".omp", "agent"), sessionDir = join(root, "sessions"), cwd = join(root, "workspace");
const sessionId = randomUUID(), toolName = "harness_probe", nonce = randomUUID(), progress = randomUUID();
const answer = live ? nonce : "大".repeat(370000) + nonce;
let resultDelivered = false;
let calls = 0, cancelProbe = false;
let tuiRequestReceived = false;
const tuiMessage = "TUI verification " + randomUUID();
const provider = createServer(async (req, res) => {
	let raw = "";
	for await (const chunk of req) raw += chunk;
	const body = JSON.parse(raw);
	const visibleTools = (body.tools ?? []).map(t => t.name);
	const tuiRequest = JSON.stringify(body.messages).includes(tuiMessage);
	if (tuiRequest) tuiRequestReceived = true;
	const useTool = !tuiRequest && visibleTools.length > 0 && (cancelProbe || !body.messages.some(m => JSON.stringify(m).includes(nonce)));
	res.writeHead(200, { "Content-Type": "text/event-stream" });
	const event = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
	event("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 1, output_tokens: 0 } } });
	if (useTool) {
		event("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call_fixture", name: visibleTools[0], input: {} } });
		event("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: "{}" } });
	} else {
		event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
		event("content_block_delta", { index: 0, delta: { type: "text_delta", text: tuiRequest ? "TUI-OK" : answer } });
	}
	event("content_block_stop", { index: 0 });
	event("message_delta", { delta: { stop_reason: useTool ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
	event("message_stop", {}); res.end();
});
let transport, relay, failure;
const events = [];
async function until(predicate) {
	const deadline = Date.now() + 120_000;
	while (!predicate()) {
		if (failure) throw failure;
		if (relay?.refusal) throw Error("Provider refused binary probe with HTTP " + relay.refusal.status);
		if (relay?.exhausted) throw Error("Binary probe request or time budget exhausted");
		if (Date.now() > deadline) throw Error("OMP timeout. Events: " + events.slice(-12).map(e => e.type).join(", "));
		await sleep(20);
	}
}
// Drive the configured-off branches with the pinned executable. No desktop
// audio, external login or prediction provider should be needed for these.
async function checkConditionalCommands(transport) {
	const rpc = async (command, args) => (await transport.request(command, args)).data;
	const providerId = "fixture-unregistered";
	const { providers } = await rpc("get_login_providers");
	assert(providers.length > 0 && providers.every(p => typeof p.id === "string" && typeof p.name === "string"));
	assert(!providers.some(p => p.id === providerId));
	await assert.rejects(rpc("login", { providerId }), /Unknown OAuth provider/);
	assert.deepEqual((await rpc("get_logout_accounts", { providerId })).accounts, []);
	await assert.rejects(rpc("logout", { providerId, credentialId: 1 }), /not stored/);

	const position = { text: "autocomp", cursor: 8 };
	assert.deepEqual(await rpc("predict_word", position), { suffix: null });
	await assert.rejects(rpc("predict_word", { ...position, cursor: 9 }), /cursor must be/);
	for (const accepted of [true, false]) await rpc("predict_word_feedback", { ...position, suggestion: "lete", accepted });
	await assert.rejects(rpc("predict_word_feedback", { ...position, suggestion: "lete" }), /accepted a boolean/);

	// live_connect never opens host audio. Confirm the offline provider gate
	// on that path before testing live_start, which shares the same gate.
	await assert.rejects(rpc("live_connect", { sdpOffer: "" }), /requires a non-empty sdpOffer/);
	const blocked = /Live audio requires .*offline mode/;
	await assert.rejects(rpc("live_connect", { sdpOffer: "v=0\\r\\n" }), blocked);
	await assert.rejects(rpc("live_start"), blocked);
	await assert.rejects(rpc("live_mute", { muted: true }), /No live session is active/);
	await rpc("live_stop");
	await assert.rejects(rpc("dictation_start"), /Speech-to-text is disabled/);
	await rpc("dictation_stop");
	assert.equal((await rpc("get_state")).isSettled, true);
	console.log("12 conditional RPCs verified with offline voice, disabled dictation and completion, isolated account storage");
}
const ownership = acquireSessionOwnership(root, sessionId);
try {
	await Promise.all([cwd, sessionDir, agent].map(path => mkdir(path, { recursive: true, mode: 0o700 })));
	const { model: modelId, baseUrl: target, apiKey: key } = credentials ?? {
		model: "fixture", baseUrl: "http://127.0.0.1:" + await listenIsolated(provider), apiKey: "fixture",
	};
	relay = await boundedModelRelay(target, {
		model: modelId, apiKey: key, maxRequests, timeoutMs: 180000, stopOnRefusal: true,
		observe(body) {
			assert(!JSON.stringify(body.messages).includes(progress), "A partial update leaked into the model transcript");
			const visible = (body.tools ?? []).map(t => t.name.replace(/^_/, ""));
			if (!cancelProbe) assert.deepEqual(visible, [toolName], "Unexpected probe tool inventory");
			if (live) {
				const text = JSON.stringify(body);
				if ([process.cwd(), key, relay.token].some(value => text.includes(JSON.stringify(value).slice(1, -1)))) {
					throw Error("Unexpected content in binary probe");
				}
				console.log("Relay", relay.requests + 1, "of", maxRequests, "binary");
			}
			if (calls === 1 && body.messages.some(m => m.role === "user" && Array.isArray(m.content) &&
				m.content.some(b => b.type === "tool_result" && !b.is_error && JSON.stringify(b.content).includes(nonce)))) resultDelivered = true;
		},
	});
	const { baseUrl, token: apiKey } = relay;
	// Keep the large, local framing payload out of automatic compaction.
	const model = { id: modelId, name: modelId, maxTokens: 4096, contextWindow: live ? 131072 : 1000000, reasoning: false, input: ["text"] };
	writeProfile(root, { providers: { probe: { api: "anthropic-messages", baseUrl, apiKey: "OMP_PROBE_API_KEY", models: [model] } } },
		live ? {} : { models: { offline: true }, spelling: { autocomplete: "off" }, stt: { enabled: false } });
	const request = async (type, args) => (await transport.request(type, args)).data;
	const sessionEnv = { PATH: process.env.PATH, HOME: root, USERPROFILE: root, ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root } : {}), PI_CODING_AGENT_DIR: agent, OMP_PROBE_API_KEY: apiKey };
	const extensionPath = join(root, "startup.mjs");
	await writeFile(extensionPath, `export default api => api.on("session_start", async (_event, ctx) => { await ctx.ui.confirm("Startup probe", "Continue?"); });`);
	async function start(resumed, startup = false) {
		events.length = 0;
		const session = await openOmpSession({
			conversationId: sessionId, executable, cwd, beforeBind: ownership.bind,
			args: ["--mode", "rpc-ui", "--model", "probe/" + modelId, ...(startup ? ["-e", extensionPath] : ["--no-tools", "--no-extensions"]), "--no-skills", "--no-context-files", "--no-rules", "--session-dir", sessionDir],
			env: sessionEnv,
			onExit: error => { failure = error; },
			onEvent: ({ frame }, reply) => {
				events.push(frame);
				if (frame.type === "extension_ui_request" && frame.method === "confirm")
					reply({ type: "extension_ui_response", id: frame.id, confirmed: true });
				if (frame.type === "host_tool_call") {
					assert.equal(frame.toolName, toolName);
					calls++;
					if (cancelProbe) return;
					const content = [{ type: "text", text: nonce }];
					reply({ type: "host_tool_update", id: frame.id, partialResult: { content: [{ type: "text", text: progress }] } });
					reply({ type: "host_tool_result", id: frame.id, result: { content } });
				}
			},
		}, {
			sessionDir, resume: resumed,
			tools: [{ name: toolName, label: "Probe", description: "Return the one-time verification code", loadMode: "essential", parameters: { type: "object", properties: {}, additionalProperties: false } }],
			schemes: [{ scheme: "harness-probe", description: "Test resource" }],
		});
		transport = session.transport;
		assert.equal(session.state.isSettled, true);
	}
	const started = performance.now();
	await start(false);
	const firstStartupMs = Math.round(performance.now() - started);
	if (!live) {
		const secondId = randomUUID(), secondDir = join(root, "other-session");
		await mkdir(secondDir);
		const nextStarted = performance.now();
		const second = await openOmpSession({
			conversationId: secondId, executable, cwd, env: sessionEnv,
			args: ["--mode", "rpc-ui", "--model", "probe/" + modelId, "--no-tools", "--session-dir", secondDir],
			onEvent() {}, onExit: error => { failure = error; },
		}, { sessionDir: secondDir, resume: false, tools: [], schemes: [] });
		try {
			if (["darwin","linux"].includes(process.platform)) {
				const rssKiB = [transport.pid,second.transport.pid].map(pid => Number(execFileSync("ps", ["-o","rss=","-p",String(pid)], { encoding: "utf8" }).trim()));
				console.log("Two ready OMP processes", JSON.stringify({ startupMs: [firstStartupMs, Math.round(performance.now() - nextStarted)], rssKiB }));
			}
			const lease = (await second.transport.request("get_session_lease", { sessionIds: [sessionId] })).data;
			assert.ok(Array.isArray(lease.held) && Array.isArray(lease.unknown));
			console.log("Concurrent OMP lease observed as", lease.held.includes(sessionId) ? "held" : lease.unknown.includes(sessionId) ? "unknown" : "free");
			assert.equal((await transport.request("get_state")).data.sessionId, sessionId);
			assert.equal(second.state.sessionId, secondId);
			await checkConditionalCommands(second.transport);
			assert.equal(relay.requests, 0);
		} finally { await second.transport.close(); }
	}
	const result = await transport.request("prompt", { message: "Call harness_probe once and reply with the exact verification code it returns." });
	await until(() => events.some(e => e.type === "prompt_result" && e.id === result.id));
	const outcome = events.find(e => e.type === "prompt_result" && e.id === result.id);
	assert.equal(outcome.status, "completed", live ? "Binary probe prompt failed" : "Prompt failed: " + String(outcome.error ?? "unknown"));
	await until(() => events.some(e => e.type === "session_settled"));
	assert.equal(calls, 1, "The configured model must call the host tool");
	assert(events.some(e => e.type === "tool_execution_update" && e.toolName === toolName &&
		e.partialResult?.content?.[0]?.text === progress), "Missing native host tool progress");
	assert(resultDelivered, "The next model request must include the probe tool result");
	assert.ok(events.some(e => e.type === "message_end" && e.message?.role === "assistant" && e.message.content.some(b => b.type === "text" && b.text.includes(nonce))), "Assistant must return the unseen tool result");
	await transport.close();
	await start(true);
	assert.ok(JSON.stringify(await request("get_entries", {})).includes(answer));
	if (!live) {
		cancelProbe = true;
		const pending = await transport.request("prompt", { message: "Call the probe again." });
		await until(() => calls === 2);
		await request("abort");
		await until(() => events.some(e => e.type === "host_tool_cancel"));
		await until(() => events.some(e => e.type === "prompt_result" && e.id === pending.id && e.status === "aborted"));
		await transport.close();
		// Rebind only after the PTY process has closed. Keep the same product lock throughout.
		assert.throws(() => acquireSessionOwnership(root, sessionId), /exclusive OMP session/);
		const tui = pty.spawn(executable, ["--session-dir", sessionDir, "--session-id", sessionId, "--no-tools", "--no-context-files", "--no-rules", "--no-skills", tuiMessage], { cwd, env: { ...sessionEnv, TERM: "xterm-256color" }, cols: 100, rows: 28 });
		ownership.bind(tui.pid);
		let tuiExited = false;
		const closed = new Promise(resolve => tui.onExit(status => { tuiExited = true; resolve(status); }));
		let rendered = "";
		tui.onData(data => { rendered = (rendered + data).slice(-16000); });
		try {
			await until(() => tuiRequestReceived && rendered.includes("TUI-OK"));
			tui.write("\x04");
			const timeout = setTimeout(() => tui.kill(), 8000);
			let exit;
			try { exit = await closed; } finally { clearTimeout(timeout); }
			assert.equal(exit.exitCode, 0, "TUI must drain and close normally");
		} catch (error) {
			// A closed ConPTY no longer has a console that node-pty can attach to.
			if (!tuiExited) tui.kill();
			await closed;
			throw error;
		}
		await start(true, true);
		assert.ok(JSON.stringify(await request("get_entries", {})).includes(tuiMessage), "RPC must recover the change made by the official TUI");
		assert.ok(events.some(e => e.type === "extension_ui_request" && e.method === "confirm" && e.title === "Startup probe"));
	}
	console.log("PASS", lock.tag, modelId, "restricted tool round trip, settled, persisted session recovery");
} finally {
	try { await transport?.close(); } finally {
		ownership.release();
		await relay?.close();
		if (live && relay) console.log("Binary probe requests", relay.requests, "of", maxRequests, relay.statuses);
		if (provider.listening) await new Promise(resolve => provider.close(resolve));
		await removeOmpFixture(root, [root], executable);
	}
}
