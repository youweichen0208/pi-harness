import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { projectedPi } from "./lib/pi-snapshot-browser.mjs";
/** Zero-token regression for duplicate notices (#44) and file drop overlays (#38).
 * Run after npm run build. Uses an isolated server/data directory. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";

const data = mkdtempSync(join(tmpdir(), "pi-notice-drop-"));
const server = await startIsolatedHarness({ env: { ...profileEnv(data), PI_WEB_CWD: data } });
const { port } = server;
let browser;
// Replays incoming notices and native file drag events against the real UI.
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	const errors = [];
	page.on("pageerror", error => errors.push(String(error)));
	let socket;
	await page.routeWebSocket("**/ws", route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(message => upstream.send(message));
		upstream.onMessage(wire => {
			const message = JSON.parse(wire.toString());
			if (message.type === "snapshot" || message.type === "snapshot_delta") Object.assign(message.state, projectedPi(message.state));
			route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator(".inputbar textarea:enabled").waitFor();
	await page.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	for (let i = 0; i < 4; i++) socket.send(JSON.stringify({ type: "notice", level: "error", text: "目录不可读：ENOENT: repeated-directory" }));
	await page.waitForFunction(() => document.querySelector(".notice-count")?.textContent === "×4");
	assert.equal(await page.locator(".notice").count(), 1);
	await page.locator(".notice-close").click();
	assert.equal(await page.locator(".notice").count(), 0);
	console.log("PASS: identical notices collapse and dismiss together");
	const warning = "Pi MCP stdio fixture failed to start";
	socket.send(JSON.stringify({ type: "notice", level: "warning", text: warning }));
	await page.locator(".notice").getByText(warning, { exact: true }).waitFor();
	await page.locator(".notice-close").click();
	assert.equal(await page.locator(".notice").count(), 0);
	const transfer = await page.evaluateHandle(() => {
		const transfer = new DataTransfer();
		transfer.items.add(new File(["hello"], "drop-regression.txt", { type: "text/plain" }));
		return transfer;
	});
	await page.locator(".app").dispatchEvent("dragover", { dataTransfer: transfer });
	await page.locator(".app-drop-overlay").waitFor();
	await page.locator(".inputbar").dispatchEvent("dragover", { dataTransfer: transfer });
	await page.locator(".inputbar").dispatchEvent("drop", { dataTransfer: transfer });
	await page.locator(".attach-chip.file").waitFor();
	assert.equal(await page.locator(".app-drop-overlay").count(), 0, "window drop overlay must disappear after child handles upload");
	assert.equal(await page.locator(".drop-overlay").count(), 0);
	for (const event of ["dragend", "blur", "Escape"]) {
		await page.locator(".app").dispatchEvent("dragover", { dataTransfer: transfer });
		await page.locator(".app-drop-overlay").waitFor();
		if (event === "Escape") await page.keyboard.press("Escape");
		else await page.evaluate(type => window.dispatchEvent(new Event(type)), event);
		await page.locator(".app-drop-overlay").waitFor({ state: "detached" });
	}
	assert.deepEqual(errors, []);
	console.log("PASS: child upload clears all drag overlays");
} finally {
	await browser?.close();
	await server.stop();
	rmSync(data, { recursive: true, force: true });
}
