import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { captureClipboard } from "./lib/chat-actions.mjs";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";

// Render the real command card with controlled transport state, without a model or server.
const fixture = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '/src/i18n.tsx';
import { ToolCallBlock } from '/src/components/ToolCallBlock.tsx';
import '/src/styles.css';
const root = createRoot(document.getElementById('root'));
window.renderCommand = (overrides = {}, key = 'stable') => {
 const view = { status:{running:true,isError:false,startReceivedAt:Date.now()}, streaming:true, connected:true, liveOutput:'[1/104] smoke-runner-test', lastOutputAt:Date.now()-31000, ...overrides };
 const block = { type: 'toolCall', id: key, name: 'bash', argumentsText: JSON.stringify({ command: 'npm run test:smoke', timeout: 300 }) };
 root.render(React.createElement(LanguageProvider, {}, React.createElement(ToolCallBlock, { key, block, view })));
};
window.renderCommand();`;
const cacheDir = mkdtempSync(join(tmpdir(), "bash-feedback-vite-"));
let browser, server;
try {
	server = await createServer({
		configFile: false,
		cacheDir,
		root: fileURLToPath(new URL("../web", import.meta.url)),
		server: { host: "127.0.0.1", port: 9890, strictPort: false },
		plugins: [{
			name: "command-feedback-fixture",
			resolveId(id) { if (id === "/fixture.js") return "\0command-fixture"; },
			load(id) { if (id === "\0command-fixture") return fixture; },
			configureServer(server) {
				server.middlewares.use((req, res, next) => {
					if (req.url !== "/fixture") return next();
					res.setHeader("Content-Type", "text/html");
					res.end('<html><body><div class="design-workspace"><div class="execution" id="root"></div></div><script type="module" src="/fixture.js"></script></body></html>');
				});
			},
		}],
	});
	await server.listen();
	browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
	const page = await browser.newPage();
	await page.emulateMedia({ reducedMotion: "reduce" });
	const errors = []; page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
	page.setDefaultTimeout(12000);
	await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/fixture`);
	const clipboard = await captureClipboard(page);
	const row = page.locator(".execution-tool");
	const toggle = row.locator(".execution-disclosure");
	const state = name => row.and(page.locator('[data-tool-state="' + name + '"]')).waitFor();
	const silent = page.getByText(/No new output yet|未收到新输出/);
	await silent.waitFor();
	assert.equal(await row.count(), 1);
	assert.equal(await page.getByRole("button", { name: /在终端|terminal/i }).count(), 0);
	assert.match(await row.locator(".execution-ticker").innerText(), /smoke-runner-test/);
	assert.doesNotMatch(await toggle.innerText(), /300/);
	await toggle.click();
	await row.locator(".execution-stream small").waitFor();
	assert.equal(await silent.count(), 1);
	assert.equal(await row.locator(".execution-ticker").count(), 0);
	for (const theme of ["light", "dark"]) {
		await page.evaluate(theme => document.documentElement.dataset.appearance = theme, theme);
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 800 });
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no horizontal overflow");
		}
	}
	await page.evaluate(() => window.renderCommand({ lastOutputAt: Date.now(), liveOutput: "[2/104] next" }));
	await silent.waitFor({ state: "detached" });
	assert.equal(await row.locator(".execution-stream pre").innerText(), "[2/104] next");
	await page.evaluate(() => window.renderCommand({ connected: false }));
	await page.getByText(/Disconnected|连接已断开/).waitFor();
	assert.equal(await row.locator(".execution-verb").evaluate(el => getComputedStyle(el).animationName), "none");
	assert.equal(await row.locator(".execution-stream small").count(), 0);
	await page.evaluate(() => window.renderCommand({ lastOutputAt: undefined }, "remounted"));
	await row.locator(".execution-ticker").waitFor();
	assert.equal(await silent.count(), 0, "an unknown receipt time cannot show a silence warning");
	await page.clock.install();
	await page.evaluate(() => window.renderCommand({ lastOutputAt: undefined, liveOutput: "" }, "first-output"));
	await page.locator('[data-tool-call-id="first-output"]').waitFor();
	await page.clock.fastForward(31000);
	await page.getByText(/部分命令会在结束时才输出|Some commands only print/).waitFor();
	await page.evaluate(() => window.renderCommand({ lastOutputAt: Date.now(), liveOutput: "received" }, "first-output"));
	await page.getByText("received", { exact: true }).waitFor();
	await page.evaluate(() => window.renderCommand({ status: { running: false, isError: false, exitCode: 0 } }));
	await state("finished");
	assert.match(await row.innerText(), /等待结果|Waiting for result/);
	assert.equal(await silent.count(), 0);
	await page.evaluate(() => window.renderCommand({ result: { id: "result", role: "toolResult", isError: true, content: [{ type: "text", text: "failed" }], details: { exitCode: 7 } } }));
	await state("failed");
	assert.equal(await row.locator(".execution-exit").textContent(), "exit 7");
	assert.match(await toggle.ariaSnapshot(), /npm run test:smoke/);
	assert.match(await toggle.evaluate(el => el.getAttribute("aria-describedby").split(" ").map(id => document.getElementById(id)?.textContent).join(" ")), /exit 7/);
	await row.locator(".execution-controls .copy-btn").click();
	assert.equal(await clipboard(), "failed");
	assert.equal(await row.locator(".execution-stream").count(), 0);
	await page.evaluate(() => window.renderCommand({ result: { id: "ok", role: "toolResult", isError: false, content: [{ type: "text", text: "fatal: " + "x".repeat(420) }], details: { exitCode: 0 } } }));
	await state("success");
	assert.equal(await row.locator(".execution-status,.execution-output[data-failed]").count(), 0, "output text cannot override the native result");
	await toggle.click();
	await page.setViewportSize({ width: 360, height: 800 });
	await row.locator(".bash-output-lines.has-overflow").waitFor();
	await row.locator(".execution-wrap").click();
	assert(await row.locator(".bash-output-lines").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	assert.deepEqual(errors, []);
	console.log("PASS quiet and disconnected commands, pending result, failure, clipboard, light/dark and narrow layouts");
} finally {
	try {
		await Promise.all([browser?.close(), server?.close()]);
	} finally {
		rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5 });
	}
}
