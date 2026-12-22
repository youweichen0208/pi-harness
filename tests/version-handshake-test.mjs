import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-version-"));
const expected = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const data = join(root, "data"), sockets = [];
let server;
try {
	server = await startIsolatedHarness({ env: { ...profileEnv(data), PI_WEB_CWD: root } });
	const origin = "http://127.0.0.1:" + server.port;
	const health = await (await fetch(origin + "/api/health")).json();
	assert.equal(health.piVersion, "1.10.0");
	assert.equal(health.ompVersion, undefined);
	assert(!existsSync(join(data, "pi", "workbench.sqlite")), "cold start without a journal must not create an index");
	for (const path of ["/", "/index.html", "/workspace"]) {
		const response = await fetch(origin + path);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.match(await response.text(), /<!doctype html>/i);
	}
	async function socket(hello) {
		const ws = new WebSocket(origin.replace("http:", "ws:") + "/ws", { origin });
		sockets.push(ws);
		const frames = [];
		ws.on("message", bytes => frames.push(JSON.parse(String(bytes))));
		await once(ws, "open", { signal: AbortSignal.timeout(10000) });
		const send = frame => ws.send(JSON.stringify(frame));
		send(hello);
		const wait = async type => {
			const deadline = Date.now() + 15000;
			while (!frames.some(m => m.type === type) && Date.now() < deadline) await pause(25);
			assert(frames.some(m => m.type === type), "missing " + type);
		};
		await wait("ready");
		assert.equal(frames[0].type, "ready");
		assert.equal(frames[0].serverVersion, expected);
		assert.equal(frames[0].protocolVersion, PROTOCOL_VERSION);
		return { frames, send, wait, ws };
	}
	// Deliberate negative clients include the actual v93 missing-version shape.
	const blocked = await Promise.all([undefined, 93, PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1, String(PROTOCOL_VERSION)].map(protocolVersion =>
		socket({ type: "hello", clientId: "legacy-" + String(protocolVersion), protocolVersion })));
	for (const peer of blocked) {
		peer.send({ type: "get_state" });
		peer.send({ type: "list_projects" });
		peer.send({ type: "prompt", text: "must not be queued", requestId: "never" });
		peer.send({ type: "hello", clientId: "retry", protocolVersion: PROTOCOL_VERSION });
	}
	await pause(250);
	assert(!existsSync(join(data, "pi", "workbench.sqlite")), "legacy clients must not attach a workbench");
	const current = await socket({ type: "hello", clientId: "current", protocolVersion: PROTOCOL_VERSION });
	await current.wait("snapshot");
	const state = current.frames.find(m => m.type === "snapshot").state;
	assert.equal(state.runtime.version, health.piVersion);
	assert(state.activity && !("omp" in state));
	await Promise.all(blocked.map(peer => peer.wait("heartbeat")));
	for (const peer of blocked) {
		assert.equal(peer.ws.readyState, WebSocket.OPEN);
		assert.deepEqual(peer.frames.filter(m => m.type !== "heartbeat").map(m => m.type), ["ready"]);
	}
	console.log("PASS version, health, uncached HTML, ready first, isolated legacy clients and heartbeat");
} finally {
	for (const ws of sockets) ws.terminate();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 8 });
}
