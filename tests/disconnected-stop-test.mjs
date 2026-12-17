// A lost WebSocket must not leave a live timer or deliver Stop to another chat.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";

const root = await mkdtemp(join(tmpdir(), "disconnected-stop-"));
let server, browser;
try {
	server = await startIsolatedHarness({ env: {
		PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_WEB_OMP_HOME: join(root, "agent"),
	} });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	const stopped = [];
	const conversations = new Map();
	let socket, hold, generation = 0;
	await page.addInitScript(() => localStorage.setItem("pi-harness:lang", "zh"));
	await page.routeWebSocket("**/ws", route => {
		socket = route;
		const current = ++generation;
		const upstream = route.connectToServer();
		// Hold the next handshake until the click. Relying on the reconnect
		// backoff races a busy browser and can click an already reconnected chat.
		const handshake = hold?.promise;
		route.onMessage(async wire => {
			const msg = JSON.parse(String(wire));
			if (msg.type === "abort") {
				stopped.push(current);
				return;
			}
			await handshake;
			// Use a second isolated client so the entire session, including
			// activity and subsequent snapshots, belongs to the other chat.
			if (current === 3 && msg.type === "hello") msg.clientId = crypto.randomUUID();
			upstream.send(JSON.stringify(msg));
		});
		upstream.onMessage(wire => {
			const msg = JSON.parse(String(wire));
			if (msg.type === "snapshot_delta") return;
			if (msg.type === "snapshot") {
				conversations.set(current, msg.state.conversationId);
				Object.assign(msg.state, {
					isStreaming: true, streamingMessage: null, omp: projectedOmp(msg.state),
					messages: [{ id: "question", role: "user", content: [{ type: "text", text: "Check " + current }] }],
				});
			}
			route.send(JSON.stringify(msg));
		});
	});
	await page.goto("http://127.0.0.1:" + server.port);
	await page.locator(".waiting-indicator").waitFor();
	assert.deepEqual(stopped, []);
	for (const next of [2, 3]) {
		hold = Promise.withResolvers();
		await socket.close();
		await page.locator(".agent-working.disconnected", { hasText: "连接已中断" }).waitFor();
		assert.equal(await page.locator(".agent-working .working-duration").count(), 0);
		await page.locator(".input-tools .stop").click();
		await page.locator(".notices", { hasText: "重连后将尝试停止当前对话" }).first().waitFor();
		assert.deepEqual(stopped, next === 2 ? [] : [2], "Stop must wait for a fresh snapshot");
		hold.resolve();
		await page.getByText("Check " + next, { exact: true }).waitFor();
		await page.locator(".waiting-indicator").waitFor();
		assert.equal(generation, next);
		assert.equal(conversations.get(next) === conversations.get(1), next === 2);
		assert.deepEqual(stopped, [2], "Only the original conversation receives the queued Stop");
	}
	console.log("PASS disconnected stop, no stale timer, abort only after a matching reconnect");
} finally {
	await browser?.close();
	await server?.stop();
	await rm(root, { recursive: true, force: true });
}
