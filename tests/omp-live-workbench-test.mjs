// Explicit opt-in only. Synthetic workspace and temporary credentials are removed on exit.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, copyFile, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
if (!process.argv.includes("--claude-settings")) throw Error("Select --claude-settings to authorize a live model request");
const root = await mkdtemp(join(tmpdir(), "omp-live-"));
const home = join(root, "home"), cwd = join(root, "project");
let server, ws;
try {
	const settings = JSON.parse(await readFile(join(homedir(), ".claude", "settings.json"), "utf8"));
	const baseUrl = settings.env.ANTHROPIC_BASE_URL, apiKey = settings.env.ANTHROPIC_AUTH_TOKEN ?? settings.env.ANTHROPIC_API_KEY;
	const modelId = settings.model.replace(/\[1m\]$/i, "");
	assert.equal(new URL(baseUrl).protocol, "https:"); assert(apiKey && modelId);
	const wiki = process.argv.includes("--wiki");
	const profile = join(home, ".omp", "agent");
	await Promise.all([cwd, profile].map(p => mkdir(p, { recursive: true, mode: 0o700 })));
	await writeFile(join(profile, "models.yml"), JSON.stringify({ providers: { configured: { api: "anthropic-messages", baseUrl, apiKey, models: [{ id: modelId, name: modelId, input: ["text"], contextWindow: 131072, maxTokens: 4096 }] } } }), { mode: 0o600 });
	const nonce = randomUUID();
	if (wiki) {
		const target = join(root, "data", "omp", "profiles", "wiki", ".omp", "agent");
		await mkdir(target, { recursive: true, mode: 0o700 });
		await copyFile(join(profile,"models.yml"),join(target,"models.yml"));
		await writeFile(join(cwd,"marker.md"), "# Verification\n" + nonce);
	}
	server = await startIsolatedHarness({ env: { PI_WEB_OMP_HOME: home, PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: join(root, "data"), PI_WEB_OMP_CACHE_DIR: process.env.PI_WEB_OMP_CACHE_DIR ?? join(tmpdir(), "pi-harness-test-omp") } });
	ws = new WebSocket("ws://127.0.0.1:" + server.port + "/ws");
	let state, accepted = false;
	ws.on("message", data => {
		const m = JSON.parse(data);
		if (m.type === "snapshot") state = m.state;
		if (m.type === "snapshot_delta" && state?.rev === m.baseRev) state = { ...m.state, messages: [...state.messages, ...m.appended] };
		if (m.type === "prompt_result" && m.ok) accepted = true;
	});
	async function wait(check) { const end = Date.now() + 120000; while (!check()) { if (Date.now() > end) throw Error("Live OMP workbench timed out"); await delay(100); } }
	await new Promise((ok, fail) => { ws.once("open", ok); ws.once("error", fail); });
	ws.send(JSON.stringify({ type: "hello", clientId: "live-verification", ...(wiki ? {wikiCwd:cwd} : {}) }));
	await wait(() => state?.omp?.ready && state.model?.id === modelId);
	ws.send(JSON.stringify({ type: "prompt", requestId: randomUUID(), text: wiki ? "Read marker.md using wiki_read. Reply with exactly the verification code in that file." : "Reply with exactly this text. " + nonce, target: { cwd: state.cwd, sessionId: state.sessionId, conversationId: state.conversationId } }));
	await wait(() => accepted && !state.isStreaming && state.messages.some(m => m.role === "assistant" && m.content.some(b => b.type === "text" && b.text.includes(nonce))));
	if (wiki) assert(state.messages.some(m => m.role === "toolResult" && m.toolName === "wiki_read" && !m.isError));
	console.log("PASS live OMP WebSocket", wiki ? "Wiki host tool" : "ordinary chat", state.omp.version, modelId);
} finally { ws?.terminate(); await server?.stop(); await rm(root, { recursive: true, force: true }); }
