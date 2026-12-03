import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
const root = mkdtempSync(join(tmpdir(), "pg-repair-")), agent = join(root, "agent");
mkdirSync(agent);
let calls = 0;
const code = "stack = []\nstack.append(x)\n";
const mock = createServer(async (req, res) => {
	for await (const _ of req) { /* Drain request. */ }
	calls++;
	res.writeHead(200, { "content-type": "text/event-stream" });
	res.write("data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "```python\n" + code + "```" }, finish_reason: null }] }) + "\n\n");
	res.end("data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n");
});
const port = await listenIsolated(mock);
writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:" + port, apiKey: "test", models: [{ id: "mock", name: "Mock", input: ["text"], contextWindow: 128000, maxTokens: 4096 }] } } }));
writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "mock" }));
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: agent } });
	browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	const page = await browser.newPage({ viewport: { width: 1300, height: 950 } });
	const errors = []; page.on("pageerror", e => errors.push(e.message));
	await page.goto("http://127.0.0.1:" + harness.port);
	const input = page.locator(".inputbox textarea");
	await input.fill("Show a Python example"); await input.press("Enter");
	const block = page.locator(".msg-assistant .msg-text .codeblock").last();
	const copy = block.getByRole("button", { name: "复制", exact: true });
	await copy.waitFor();
	await page.locator(".composer-action.stop").waitFor({ state: "hidden" });
	assert.equal(await block.getByRole("button").count(), 1);
	assert.equal(await copy.innerText(), "");
	assert.equal(await block.locator("details").count(), 0);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.bringToFront();
	await copy.focus();
	await copy.press("Enter");
	await block.getByRole("button", { name: "已复制", exact: true }).waitFor();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code);
	assert.equal(calls, 1);
	assert.deepEqual(errors, []);
	console.log("PASS chat Python block: icon-only keyboard copy preserves source");
} finally {
	await browser?.close(); await harness?.stop(); mock.closeAllConnections(); await new Promise(r => mock.close(r)); rmSync(root, { recursive: true, force: true });
}
