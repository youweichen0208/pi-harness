import assert from "node:assert/strict";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";

// Render the real command card with controlled transport state, without a model or server.
const fixture = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '/src/i18n.tsx';
import { BashGroup } from '/src/components/BashGroup.tsx';
import '/src/styles.css';
const root = createRoot(document.getElementById('root'));
window.renderCommand = (overrides = {}, key = 'stable') => {
 const view = { status:{running:true,isError:false,startReceivedAt:Date.now()}, streaming:true, connected:true, liveOutput:'[1/104] smoke-runner-test', lastOutputAt:Date.now()-31000, ...overrides };
 root.render(React.createElement(LanguageProvider, {}, React.createElement(BashGroup, { key, active:true, items:[{block:{type:'toolCall',id:'fixture',name:'bash',argumentsText:JSON.stringify({command:'npm run test:smoke',timeout:300})},view}] })));
};
window.renderCommand();`;
const server = await createServer({ configFile: false, root: fileURLToPath(new URL("../web", import.meta.url)), server: { host: "127.0.0.1", port: 9890, strictPort: false }, plugins: [{ name: "command-feedback-fixture", resolveId(id) { if (id === "/fixture.js") return "\0command-fixture"; }, load(id) { if (id === "\0command-fixture") return fixture; }, configureServer(server) {
	server.middlewares.use((req, res, next) => {
		if (req.url === "/fixture") { res.setHeader("Content-Type", "text/html"); res.end('<html><body><div class="design-workspace"><div class="normal-chat-tools" id="root"></div></div><script type="module" src="/fixture.js"></script></body></html>'); }
		else next();
	});
} }] });
let browser;
try {
	await server.listen();
	browser = await chromium.launch({ executablePath: CHROME_PATH || chromium.executablePath(), headless: true });
	const page = await browser.newPage();
	await page.emulateMedia({ reducedMotion: "reduce" });
	const errors = []; page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
	page.setDefaultTimeout(12000);
	await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/fixture`);
	console.log("DBG", JSON.stringify(await page.evaluate(() => ({ live: !!document.querySelector('.process-group-live'), attr: document.querySelector('.bash-row')?.getAttribute('data-bash-live'), groupOpen: document.querySelector('.process-group')?.className, text: document.body.innerText }))));
	await page.getByText(/No new output yet|未收到新输出/).waitFor();
	assert.equal(await page.locator(".bash-group").count(), 1);
	assert.equal(await page.getByRole("button", { name: /在终端|terminal/i }).count(), 0);
	assert.equal(await page.locator(".bash-detail-card button").count() > 0, true);
	// 收起的命令组也要看得到这条静默提示：组头把行内反馈镜像过来。
	if (!await page.locator(".bash-output-feedback").isVisible()) await page.locator(".bash-row-head").click();
	await page.locator(".bash-output-feedback").waitFor();
	assert.doesNotMatch(await page.locator(".bash-shell-heading").innerText(), /300/);
	for (const theme of ["light", "dark"]) {
		await page.evaluate(theme => document.documentElement.dataset.appearance = theme, theme);
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 800 });
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no horizontal overflow");
			await page.screenshot({ path: `/tmp/pi-bash-feedback-${theme}-${width}.png`, animations: "disabled" });
		}
	}
	await page.evaluate(() => window.renderCommand({lastOutputAt:Date.now(),liveOutput:'[2/104] next'}));
	// 静默提示在收起行上；展开后由卡内 .bash-output-feedback 承担，两者互斥。

	await page.locator(".bash-output-feedback").waitFor({state:"detached"});
	assert.equal(await page.locator(".bash-output-feedback .tool-live-spinner").count(), 0);
	await page.evaluate(() => window.renderCommand({connected:false}));
	await page.getByText(/execution status unconfirmed|执行状态待确认/).first().waitFor();
	assert.equal(await page.locator(".tool-live-spinner, .tool-live-clock").count(), 0);
	await page.evaluate(() => window.renderCommand({lastOutputAt:undefined}, 'remounted'));
	await page.locator(".bash-row .tool-live-flow").first().waitFor();
	await page.clock.install();
	await page.evaluate(() => window.renderCommand({lastOutputAt:undefined, liveOutput:''}, 'first-output'));
	await page.locator(".bash-row .tool-live-flow").first().waitFor();
	await page.clock.fastForward(31000);
	await page.getByText(/部分命令会在结束时才输出|Some commands only print/).first().waitFor();
	await page.evaluate(() => window.renderCommand({lastOutputAt:Date.now(),liveOutput:'received'}, 'first-output'));
	await page.getByText('received', {exact:true}).first().waitFor();
	await page.evaluate(() => window.renderCommand({status:{running:false,isError:false,exitCode:0}}));
	if (!await page.locator('.bash-row-body').isVisible()) await page.locator('.bash-row-head').click();
	await page.locator('.bash-row[data-tool-state="finished"]').waitFor();
	assert.doesNotMatch(await page.locator('.bash-row-head').innerText(), /Finished|执行已结束/i);
	assert.equal(await page.locator('.tool-live-spinner').count(), 0);
	await page.evaluate(() => window.renderCommand({result:{id:'result',role:'toolResult',isError:true,content:[{type:'text',text:'failed'}],details:{exitCode:7}}}));
	await page.locator('.bash-row.err').waitFor();
	assert.equal(await page.locator('.tool-live-spinner').count(), 0);
	await page.locator('.bash-shell-heading .bash-shell-status.failed').filter({hasText: /7/}).waitFor();
	assert.equal(await page.locator('.bash-output-feedback').count(), 0);
	await page.evaluate(() => window.renderCommand({result:{id:'ok', role:'toolResult', isError:false, content:[{type:'text', text:'fatal: ' + 'x'.repeat(420)}], details:{exitCode:0}}}));
	if (!await page.locator('.bash-row-body').isVisible()) await page.locator('.bash-row-head').click();
	assert.equal(await page.locator('.bash-output-feedback, .bash-shell-status.failed').count(), 0);
	const expand = page.locator('.bash-response-card .bash-group-more');
	await page.setViewportSize({ width: 360, height: 800 });
	await expand.waitFor();
	await expand.click();
	assert.equal(await expand.getAttribute('aria-expanded'), 'true');
	await expand.click();
	await page.setViewportSize({ width: 1280, height: 800 });
	await expand.waitFor({state:'detached'});
	assert.deepEqual(errors, []);
	console.log('PASS: command silence, reconnect, completion, failure, removed terminal action, light/dark and narrow layouts');
} finally { await browser?.close(); await server.close(); }
