/** Wiki panel layout and Windows titlebar regression (#35).
 * Run after npm run build. Uses an isolated server/data directory. */
import { profileEnv } from "./lib/pi-profile.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const data = mkdtempSync(join(tmpdir(), "pi-wiki-panels-"));
const fixtureModels = { providers: { fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "unused", models: ["wiki-a", "wiki-b"].map(id => ({ id, name: id, reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 4096 })) } } };
writeFileSync(join(data, "note.md"), "# Test document\n\nPanel resize fixture.\n");
let browser, harness;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: data, ...profileEnv(data, { entries: ["chat", "wiki"], models: fixtureModels }) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	const errors = [];
	page.on("pageerror", error => errors.push(String(error)));
	page.setDefaultTimeout(15000);
	await page.addInitScript(() => {
		window.electronAPI = { platform: "win32", windowAction() {}, onWindowState() { return () => {}; } };
		localStorage.setItem("pi-wiki-assistant-docked", "true");
	});
	const url = "http://127.0.0.1:" + harness.port + "/?" + new URLSearchParams({ "wiki-window": "1", cwd: data, doc: "note.md", client: "wiki-panels" });
	await page.goto(url);
	await page.locator(".wiki-prose .fp-rich-document").waitFor();
	const toggle = page.locator(".wiki-ask-toggle"), panel = page.locator(".wiki-assistant");
	const open = async () => {
		if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
		await panel.waitFor();
	};
	await open();
	const model = panel.locator(".input-tools-left .chip-model");
	await model.filter({ hasText: "wiki-a" }).waitFor({ timeout: 30000 });
	await model.click();
	await panel.locator(".dd-menu-model .dd-item").first().waitFor();
	assert.equal(await panel.locator(".model-run-settings").count(), 0, "the restricted Wiki picker must not offer unsupported global settings");
	await panel.locator(".dd-menu-model .dd-item").filter({ hasText: "wiki-b" }).first().click();
	await model.filter({ hasText: "wiki-b" }).waitFor();
	await model.click();
	await panel.locator(".dd-menu-model .dd-item").first().waitFor();
	assert.equal(await panel.locator(".model-run-settings").count(), 0, "model switch preserves restricted settings");
	await page.keyboard.press("Escape");
	await panel.locator(".dd-menu-model").waitFor({ state: "detached" });
	assert(await panel.isVisible(), "Escape closes the picker and keeps the Wiki panel open");
	const close = async () => {
		await panel.locator(".wiki-assistant-header button").last().click();
		await panel.waitFor({ state: "hidden" });
		assert(await toggle.evaluate(button => {
			const r = button.getBoundingClientRect();
			return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
		}), "Windows window controls must not cover the chat reopen button");
	};
	await close();
	await open();
	assert.match(await model.innerText(), /wiki-b/);
	for (const [side, panel, delta] of [['sidebar', '.wiki-sidebar', 70], ['chat', '.wiki-assistant', -80]]) {
		const before = (await page.locator(panel).boundingBox()).width;
		const handle = page.locator(`.wiki-resize-${side}`);
		const rect = await handle.boundingBox({ timeout: 3000 }); assert(rect, `${side} has a visible resize handle`);
		await page.mouse.move(rect.x + rect.width / 2, rect.y + 100); await page.mouse.down();
		await page.mouse.move(rect.x + rect.width / 2 + delta, rect.y + 100, {steps: 8}); await page.mouse.up();
		const after = (await page.locator(panel).boundingBox()).width;
		assert(after >= before + Math.abs(delta) - 2, `${side} width changes: ${before} -> ${after}`);
	}
	await page.reload();
	await page.locator(".wiki-prose .fp-rich-document").waitFor();
	await open();
	assert.equal(Math.round((await page.locator('.wiki-sidebar').boundingBox()).width), 320);
	assert.equal(Math.round((await page.locator('.wiki-assistant').boundingBox()).width), 480);
	await page.locator('.wiki-resize-sidebar').focus(); await page.keyboard.press('ArrowRight');
	assert.equal(Math.round((await page.locator('.wiki-sidebar').boundingBox()).width), 330);
	await page.keyboard.press('Home');
	await page.waitForFunction(() => Math.round(document.querySelector('.wiki-sidebar').getBoundingClientRect().width) === 250);
	assert.equal(Math.round((await page.locator('.wiki-sidebar').boundingBox()).width), 250);
	await page.locator('.wiki-resize-chat').dblclick();
	assert.equal(Math.round((await page.locator('.wiki-assistant').boundingBox()).width), 400);
	for (const width of [1000, 800, 600, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await close();
		await open();
		await model.filter({ hasText: "wiki-b" }).waitFor();
		assert(await panel.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1 && el.getBoundingClientRect().left >= 0));
	}
	assert.deepEqual(errors, []);
	console.log("PASS Wiki model, reopen, resize and persisted widths with Windows controls");
} finally {
	await browser?.close();
	await harness?.stop();
	rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
