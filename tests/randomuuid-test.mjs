// Insecure-context browsers still have getRandomValues. Exercise both client and PTY ids.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";

const root = await realpath(await mkdtemp(join(tmpdir(), "insecure-uuid-")));
const cwd = join(root, "project");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let server, browser;
try {
	await mkdir(cwd);
	server = await startIsolatedHarness({ env: { ...profileEnv(join(root, "data")), PI_WEB_CWD: cwd } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	const sent = [], errors = [];
	const bound = Promise.withResolvers();
	page.on("pageerror", e => errors.push(e.message));
	page.on("websocket", socket => {
		socket.on("framesent", ({ payload }) => sent.push(JSON.parse(String(payload))));
		socket.on("framereceived", ({ payload }) => {
			const event = JSON.parse(String(payload));
			if (event.type === "snapshot" && event.state.runtime?.ready) bound.resolve(event.state);
		});
	});
	await page.addInitScript(() => { delete Crypto.prototype.randomUUID; });
	await page.goto("http://127.0.0.1:" + server.port);
	await page.locator(".workspace-start-create").click();
	assert.equal(await page.evaluate(() => typeof crypto.randomUUID), "undefined");
	const clientId = sent.find(m => m.type === "hello").clientId;
	assert.match(clientId, uuid);
	await page.locator(".workspace-name-field input").fill("UUID test");
	await page.locator(".workspace-name-actions button").last().click();
	await page.locator(".project-welcome .workspace-start-create").click();
	await page.locator(".fpk-modal-foot input").fill(cwd);
	await page.locator(".fpk-open-btn").click();
	await page.locator(".project-item.active").waitFor();
	await openWorkbenchView(page, "terminal");
	await page.locator(".terminal-view").waitFor();
	if (!await page.locator(".term-tab").count()) await page.locator(".term-new-row").click();
	await page.locator(".term-xterm:not(.hidden) .xterm-helper-textarea").first().click();
	// The echo of the typed command must not satisfy the output assertion.
	await page.keyboard.type(`node -p "'UUID_' + 'FALLBACK_OK'"`);
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".term-main")?.textContent.includes("UUID_FALLBACK_OK"));
	const terminalId = sent.find(m => m.type === "terminal_create").terminalId;
	assert.match(terminalId, uuid);
	assert.notEqual(terminalId, clientId);
	const snapshot = await Promise.race([bound.promise, new Promise((_, reject) =>
		setTimeout(() => reject(Error("Did not receive a bound Pi session")), 30000).unref())]);
	assert.equal(snapshot.cwd, cwd);
	assert.deepEqual(errors, []);
	console.log("PASS non-secure browser UUIDs, bound session and PTY output");
} finally {
	await browser?.close();
	await server?.stop();
	await rm(root, { recursive: true, force: true });
}
