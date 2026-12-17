import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-page-version-"));
const errors = [], connections = [];
let server, browser;
try {
	server = await startIsolatedHarness({ env: { ...profileEnv(join(root, "data")), PI_WEB_CWD: root } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	page.setDefaultTimeout(15000);
	page.on("pageerror", err => errors.push(err.message));
	await page.addInitScript(() => {
		localStorage.setItem("pi-harness:lang", "en");
		sessionStorage.setItem("pi-web-client-id", "draft-client");
	});
	let snapshot;
	await page.routeWebSocket("**/ws", socket => {
		const frames = [];
		connections.push({ socket, frames });
		if (connections.length === 2) {
			socket.onMessage(raw => {
				const message = JSON.parse(String(raw));
				frames.push(message);
				if (message.type !== "hello") return;
				// An old server could emit a snapshot and even a dialog before ready.
				socket.send(JSON.stringify({ type: "snapshot", state: { ...snapshot, conversationId: "wrong-client", cwd: "/wrong" } }));
				socket.send(JSON.stringify({ type: "notice", level: "error", text: "early server frame" }));
				socket.send(JSON.stringify({ type: "ready", serverVersion: "2.13.2", protocolVersion: 93 }));
				socket.send(JSON.stringify({ type: "heartbeat" }));
				socket.send(JSON.stringify({ type: "extension_editor", conversationId: snapshot.conversationId, text: "do not overwrite" }));
			});
			return;
		}
		const upstream = socket.connectToServer();
		socket.onMessage(raw => { frames.push(JSON.parse(String(raw))); upstream.send(raw); });
		upstream.onMessage(raw => {
			const m = JSON.parse(String(raw));
			if (m.type === "snapshot") snapshot = m.state;
			socket.send(raw);
		});
	});
	await page.goto("http://127.0.0.1:" + server.port);
	const input = page.locator(".inputbar textarea").first();
	const draft = "在旧页面保留草稿 — draft without a request";
	await input.fill(draft);
	const id = snapshot.conversationId;
	const key = "pi-chat-draft:draft-client:" + id;
	await page.waitForFunction(([key, draft]) => sessionStorage.getItem(key) === draft, [key, draft]);
	await connections[0].socket.close();
	await page.getByText(/different versions/).first().waitFor();
	assert.equal(await page.getByText("early server frame").count(), 0);
	assert.equal(await page.evaluate(key => sessionStorage.getItem(key), key), draft);
	await page.waitForTimeout(1800);
	assert.equal(connections.length, 2);
	assert.deepEqual(connections[1].frames.map(m => m.type), ["hello"]);
	assert.equal(connections[1].frames[0].protocolVersion, PROTOCOL_VERSION);
	await page.reload();
	await page.waitForFunction(draft => document.querySelector(".inputbar textarea")?.value === draft, draft);
	assert.equal(snapshot.conversationId, id);
	assert(!connections.some(c => c.frames.some(m => m.type === "prompt")));
	assert.deepEqual(errors, []);
	console.log("PASS incompatible server: early frames isolated, one handshake, draft restored on reload without submission");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 8 });
}
