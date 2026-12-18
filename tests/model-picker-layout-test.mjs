import { profileEnv } from "./lib/pi-profile.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
const root = mkdtempSync(join(tmpdir(), "pg-repair-"));

let calls = 0;
const code = "stack = []\nstack.append(x)\n";
const mock = createServer(async (req, res) => {
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[]}'); return; }
	for await (const _ of req) { /* Drain request. */ }
	calls++;
	res.writeHead(200, { "content-type": "text/event-stream" });
	res.write("data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "```python\n" + code + "```" }, finish_reason: null }] }) + "\n\n");
	res.end("data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n");
});
const port = await listenIsolated(mock);
const models = { providers: { fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:" + port, apiKey: "test", models: Array.from({ length: 12 }, (_, i) => ({ id: i ? "mock-" + i : "mock", name: "Model " + String(i + 1).padStart(2, "0"), reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096 })) } } };
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, ...profileEnv(join(root, "data"), { models }) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	const page = await browser.newPage({ viewport: { width: 1300, height: 950 } });
	const errors = [], queries = [], matches = new Map(); page.on("pageerror", e => errors.push(e.message));
	page.on("websocket", ws => {
		const pending = new Map();
		ws.on("framesent", ({ payload }) => {
			const m = JSON.parse(String(payload));
			if (m.type === "pi_model_picker") { queries.push(m.query); pending.set(m.requestId, m.query); }
		});
		ws.on("framereceived", ({ payload }) => {
			const m = JSON.parse(String(payload));
			if (m.type === "pi_model_picker_result") matches.set(pending.get(m.requestId), m.rows);
		});
	});
	await page.goto("http://127.0.0.1:" + harness.port);

	// Open as soon as the conversation is identified. The native controls
	// arrive later and must not replace the picker or its focused input.
	await page.locator(".input-tools .dropdown").filter({ has: page.locator(".chip-model") }).getByRole("button").first().click();
	const menu = page.locator(".dd-menu-model");
	const initialSearch = await menu.getByRole("textbox").elementHandle();
	await menu.getByText("Model 12", { exact: true }).waitFor();
	await page.locator(".composer-tools-trigger").waitFor();
	assert(await initialSearch.evaluate(el => el.isConnected), "attaching native tools must preserve the model search field");
	assert.equal(await menu.locator(".dd-item").count(), 12);
	assert(queries.includes(""), "Browse in native picker order");
	assert.equal(await menu.locator(".model-count").innerText(), "12");
	assert.equal(await menu.getByText("登录账号", { exact: true }).count(), 0);
	const providers = menu.locator(".model-account-entry");
	assert(await providers.count() > 0);
	assert(await providers.evaluateAll(rows => rows.every(row => row.getAttribute("aria-label")?.includes(" · "))));
	assert.equal(await menu.locator(".model-run-settings").getAttribute("open"), null);
	const visibleRows = await menu.locator(".dd-model-scroll").evaluate(el => {
		const bounds = el.getBoundingClientRect();
		return [...el.querySelectorAll(".dd-item")].filter(item => { const r = item.getBoundingClientRect(); return r.top >= bounds.top && r.bottom <= bounds.bottom; }).length;
	});
	assert(visibleRows >= 4, "show multiple models before scrolling");
	const search = menu.getByRole("textbox");
	for (const query of ["fixture/", "mock-11", "@"]) {
		await search.fill(query);
		for (let i = 0; i < 100 && !matches.has(query); i++) await new Promise(r => setTimeout(r, 50));
		const rows = matches.get(query);
		if (query === "@") assert.deepEqual(rows, [], "removed model roles are not suggested");
		else assert(rows?.length, "Expected Pi picker results for " + query + " in " + JSON.stringify(queries.slice(-5)));
		const expected = rows.map(row => row.name);
		await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll(".dd-menu-model .dd-model-name")].map(e => e.textContent)) === JSON.stringify(expected), expected, { timeout: 5000 });
		if (query === "mock-11") assert.equal(rows[0].id, "mock-11");
	}
	await search.fill("");
	await page.waitForFunction(() => document.querySelectorAll(".dd-menu-model .dd-item").length === 12);
	const switches = menu.locator(".model-run-settings");
	await switches.locator("summary").click();
	const retry = switches.locator('select[aria-label*="重试"], select[aria-label*="retry"]');
	const warming = switches.locator('select[aria-label*="预热"], select[aria-label*="warming"]');
	assert.equal(await retry.inputValue(), "off");
	assert.equal(await warming.inputValue(), "off");
	await retry.selectOption("on");
	await page.waitForFunction(() => document.querySelector('.model-run-settings select[aria-label*="重试"], .model-run-settings select[aria-label*="retry"]')?.value === "on");
	await switches.locator("summary").click();
	await page.screenshot({ path: "/tmp/model-menu-desktop.png" });
	await page.setViewportSize({ width: 390, height: 844 });
	const bounds = await menu.boundingBox();
	assert(bounds.y >= 0 && bounds.height > 200);
	await page.evaluate(() => { document.documentElement.dataset.appearance = "dark"; document.documentElement.dataset.theme = "graphite"; });
	await menu.getByRole("textbox").focus();
	assert.equal(await menu.getByRole("textbox").evaluate(el => getComputedStyle(el).outlineStyle), "none");
	await page.screenshot({ path: "/tmp/model-menu-mobile-dark.png" });
	assert.deepEqual(errors, []);
	assert.equal(calls, 0);
	console.log("PASS model menu: 12 models, list space, filtering, collapsed settings, narrow/dark and one focus ring");

} finally {
	await browser?.close(); await harness?.stop(); mock.closeAllConnections(); await new Promise(r => mock.close(r)); rmSync(root, { recursive: true, force: true });
}
