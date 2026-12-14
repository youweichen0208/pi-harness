import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
/** Real browser, isolated transcript fixture; no model or external database calls. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
const root = mkdtempSync(join(tmpdir(), "pi-chat-find-"));
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: root, ...profileEnv(join(root, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage(); page.setDefaultTimeout(10000);
	const errors = []; page.on("pageerror", error => errors.push(error.message));
	await page.routeWebSocket("**/ws", route => {
		const upstream = route.connectToServer();
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === "snapshot") Object.assign(message.state, { omp: projectedOmp(message.state), isStreaming: false, streamingMessage: null, messages: [
				{ id: "question", role: "user", content: [{ type: "text", text: "Inspect the log" }] },
				{ id: "answer", role: "assistant", content: [{ type: "text", text: "alpha keyword\n\nalpha keyword" }] },
			] });
			if (message.type !== "snapshot_delta") route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${server.port}`);
	await page.locator('[data-msg-id="answer"]').waitFor();
	await page.keyboard.press("Control+f");
	const input = page.locator(".search-input");
	await input.fill("alpha");
	await page.locator(".search-count", { hasText: "1/2" }).waitFor();
	const checkHit = index => page.waitForFunction(i => {
		const range = CSS.highlights.get("msg-search-active")?.values().next().value;
		const paragraph = document.querySelectorAll('[data-msg-id="answer"] p')[i];
		return range?.toString() === "alpha" && paragraph?.contains(range.startContainer);
	}, index, { timeout: 3000 });
	await checkHit(0);
	for (const key of ["Enter", "Escape"]) {
		assert.equal(await input.evaluate((el, key) => {
			const event = new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true });
			el.dispatchEvent(event); return event.defaultPrevented;
		}, key), false);
		assert.equal(await input.count(), 1);
		assert.equal(await page.locator(".search-count").innerText(), "1/2");
	}
	await input.press("Enter");
	assert.equal(await page.locator(".search-count").innerText(), "2/2");
	await checkHit(1);
	await input.press("Shift+Enter");
	await checkHit(0);
	await input.clear();
	await page.waitForFunction(() => !CSS.highlights.has("msg-search-active") && !CSS.highlights.has("msg-search"), null, { timeout: 3000 });
	await input.press("Escape");
	await input.waitFor({ state: "detached" });
	await page.locator('[data-msg-id="answer"] p').first().evaluate(el => {
		const range = document.createRange(); range.selectNodeContents(el);
		const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
	});
	await page.keyboard.press("Control+f");
	await page.waitForFunction(() => document.querySelector(".search-input")?.value === "alpha keyword");
	assert.equal(await input.inputValue(), "alpha keyword", "find should use selected message text");
	await input.press("Escape");
	await page.evaluate(() => getSelection().removeAllRanges());
	await page.keyboard.press("Control+f");
	assert.equal(await input.inputValue(), "alpha keyword", "no selection should preserve the previous query");
	await input.press("Escape");
	await page.locator('.topbar').evaluate(el => {
		const range = document.createRange(); range.selectNodeContents(el);
		const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
	});
	await page.keyboard.press("Control+f");
	assert.equal(await input.inputValue(), "alpha keyword", "selection outside the conversation must not replace the query");
	assert.deepEqual(errors, []);
	console.log("PASS chat find: IME keys, ordinary navigation, selected message text, retained query, external selection isolation");
} finally {
	await browser?.close(); await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
}
