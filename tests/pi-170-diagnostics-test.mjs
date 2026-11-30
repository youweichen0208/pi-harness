/** Native invalid models.json warning crosses the host bridge with ownership. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { scrubHostEnv } from "./lib/test-env.mjs";
import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi170-diagnostics-"));
const agentDir = join(root, "agent"); mkdirSync(agentDir);
writeFileSync(join(agentDir, "models.json"), '{"providers":{"fixture":{"models":[{"id":"bad","contextWindow":"invalid"}]}}}');
const server = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: agentDir } });
let ws;
try {
	const messages = []; let state;
	ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
	ws.on("message", raw => { const m = JSON.parse(raw); messages.push(m); if (m.type === "snapshot") state = m.state; });
	await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
	const send = m => ws.send(JSON.stringify(m));
	const wait = async predicate => { for (let i = 0; i < 1000; i++) { if (predicate()) return; await sleep(20); } throw Error(`Timeout: ${server.logs}`); };
	const warnings = () => messages.filter(m => m.type === "notice" && m.level === "warning" && /models.json/.test(m.text));
	send({ type: "hello", clientId: "pi170-diagnostics", protocolVersion: PROTOCOL_VERSION });
	await wait(() => state?.conversationId && warnings().length);
	const first = state.conversationId;
	assert.equal(warnings().filter(m => m.conversationId === first).length, 1);
	send({ type: "get_state" }); send({ type: "list_models" });
	const other = join(root, "other"); mkdirSync(other);
	send({ type: "set_cwd", path: other });
	await wait(() => state?.conversationId !== first && warnings().some(m => m.conversationId === state.conversationId));
	const second = state.conversationId;
	send({ type: "switch_conversation", id: first });
	await wait(() => state.conversationId === first);
	assert.equal(warnings().filter(m => m.conversationId === first).length, 1);
	assert.equal(warnings().filter(m => m.conversationId === second).length, 1);
	console.log("PASS invalid model diagnostics: warning, deduplication and per-runtime conversation ownership");
} finally { ws?.close(); await server.stop(); rmSync(root, { recursive: true, force: true }); }
