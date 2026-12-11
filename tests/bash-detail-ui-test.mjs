import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from './lib/test-env.mjs';

const port = 8965;
assert.equal(await portUp(port), false, `Port ${port} busy`);
const root = mkdtempSync(join(tmpdir(), 'pi-edit-live-'));
const cwd = join(root, 'workspace');
mkdirSync(cwd, { recursive: true });
writeFileSync(join(cwd, 'app.ts'), 'const value = "old";\n');

const command = "python3 - <<'PY'\n" + Array.from({length:12},(_,i)=>`print(${i})`).join('\n') + '\nPY';
const running = [
 {id:'user',role:'user',content:[{type:'text',text:'Run the script'}]},
 {id:'bash',role:'assistant',content:[{type:'toolCall',id:'bash1',name:'bash',argumentsText:JSON.stringify({command})}]},
 {id:'result',role:'toolResult',toolCallId:'bash1',content:[{type:'text',text:Array.from({length:20},(_,i)=>i === 0 ? ' web/src/styles.css | 208 +++++---' : i === 1 ? ' 2 files changed, 196 insertions(+), 34 deletions(-)' : i === 2 ? 'AssertionError [ERR_ASSERTION]: expected true' : i === 3 ? '    at file:///tmp/test.mjs:91:2' : `output ${i} ${'long-output '.repeat(20)}`).join('\n')}],details:{exitCode:0}},
];
let server, browser, socket, baseState;

try {
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: join(root, 'data'), PI_CODING_AGENT_DIR: join(root, 'agent') }, stdio: ['ignore', 'pipe', 'pipe'] });
	let log = '';
	server.stdout.on('data', data => log += data);
	server.stderr.on('data', data => log += data);
	for (let n = 0; n < 100 && !await portUp(port); n++) await sleep(100);
	assert(await portUp(port), log);

	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(10000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	let conversationId;
	let phaseMessages = running;

	await page.routeWebSocket('**/ws', route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') {
				conversationId = message.state.conversationId;
				baseState = { ...message.state, messages: phaseMessages, isStreaming: false, piConfigured: true };
				route.send(JSON.stringify({ ...message, state: baseState }));
				return;
			}
			// Everything after the first frame is fixture-driven.
			if (['snapshot_delta', 'tool_status', 'terminal_list'].includes(message.type)) return;
			route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${port}`);

	// 命令组默认收起（2026-11）：先点开组头，行才可见。
	await page.locator('.process-group-head').first().click();
	await page.locator('.bash-row-head').click();
	const commandToggle = page.locator('.bash-row-head');
	assert.equal(await commandToggle.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
	await commandToggle.press('Tab');
	await page.keyboard.press('Shift+Tab');
	assert(await commandToggle.evaluate(el => el.matches(':focus-visible')));
	assert.equal(await commandToggle.locator('.bash-row-content > svg').evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
	await commandToggle.press('Enter');
	assert.equal(await commandToggle.getAttribute('aria-expanded'), 'false');
	await commandToggle.press('Enter');
	const card = page.locator('.bash-row-body');
	await card.waitFor();
	await card.locator(".trace-command-source summary").press("Enter");
	await card.locator('.bash-syntax [class^=hljs]').first().waitFor();
	assert.equal(await card.locator('.bash-numbered-line').first().locator('code').textContent(), ' web/src/styles.css | 208 +++++---');
	assert.equal(await card.locator('.bash-color-add,.bash-color-delete').count(), 0, 'raw output does not add syntax coloring');
	assert.equal(await card.locator('.bash-output-count,.bash-numbered-line > span,.bash-color-path').count(), 0);
	assert.equal(await card.locator('.bash-numbered-line.error').count(), 1);
	// One Shell card contains the full command and output; the command preview
	// and output expansion remain available without separate Request/Response heads.
	assert.match(await card.locator('.bash-shell-card .bash-detail-heading').innerText(), /Shell/);
	assert.equal(await card.locator('.bash-request-card').count(), 0);
	assert.equal(await card.locator('.bash-shell-status').count(), 0);
	const shellCommandStyle = await card.locator('.bash-request-code').evaluate(el => { const s = getComputedStyle(el); return { family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, height: s.lineHeight, zoom: s.zoom }; });
	const shellOutputStyle = await card.locator('.bash-numbered-output').evaluate(el => { const s = getComputedStyle(el); return { family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, height: s.lineHeight, zoom: s.zoom, border: s.borderTopWidth, radius: s.borderTopLeftRadius }; });
	assert.match(shellCommandStyle.family, /JetBrains Mono/);
	assert.match(shellOutputStyle.family, /JetBrains Mono/);
	for (const style of [shellCommandStyle, shellOutputStyle]) { assert.equal(style.size, '13px'); assert.equal(style.weight, '400'); assert.equal(style.height, '21px'); assert.equal(style.zoom, '1'); }
	assert.equal(shellOutputStyle.border, '0px');
	assert.equal(shellOutputStyle.radius, '0px');
	assert.equal(await card.locator('.bash-shell-card').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
	assert.equal(await card.locator('.bash-shell-card').evaluate(el => getComputedStyle(el).borderTopColor), 'rgb(236, 236, 236)');
	assert.equal(await card.locator('.bash-shell-card').evaluate(el => getComputedStyle(el).borderTopLeftRadius), '8px');
	assert.equal(await card.locator('.bash-shell-heading').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
	assert.match(await card.locator('.bash-request-code').textContent(), /python3 - <<'PY'/);
	assert.match(await card.locator('.bash-request-code').textContent(), /print\(11\)/);
	assert.equal(await card.locator('.bash-numbered-line').count(), 7);
	await card.locator('.bash-response-card .bash-group-more').click();
	assert.equal(await card.locator('.bash-numbered-line').count(), 20);
	for (const theme of ['light', 'dark']) for (const width of [1440, 375]) {
		await page.setViewportSize({width, height:1000});
		await page.evaluate(value => { document.documentElement.dataset.appearance = value; document.documentElement.dataset.theme = value === 'dark' ? 'graphite' : 'warm'; }, theme);
		assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		assert.deepEqual(await card.evaluate(el => { const s = getComputedStyle(el); return [s.borderLeftWidth, s.borderTopWidth, s.boxShadow]; }), ['0px', '0px', 'none']);
		assert(await card.locator('.bash-request-code').evaluate(el => [...el.querySelectorAll('[class^=hljs]')].some(token => getComputedStyle(token).color !== getComputedStyle(el).color)));
		const insets = await card.evaluate(el => {
			const outer = el.getBoundingClientRect();
			const inner = el.querySelector('.bash-shell-card').getBoundingClientRect();
			return [inner.left - outer.left, outer.right - inner.right];
		});
		assert(insets[0] >= 0 && insets[1] >= insets[0] - 1, `Compact Shell stays inside the row at ${width}px: ${insets}`);
		await card.screenshot({path:`/tmp/pi-bash-detail-${theme}-${width}.png`});
	}
	await card.locator('.bash-more-actions > summary').click();
	const wrap = card.locator('.bash-more-actions button[aria-pressed]');
	assert.equal(await wrap.getAttribute('aria-pressed'), 'true');
	await wrap.click();
	assert(await card.locator('.bash-numbered-output').evaluate(el => el.scrollWidth > el.clientWidth));
	await wrap.click();
	assert(await card.locator('.bash-numbered-output').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('pi:reveal-tool',{detail:{toolCallId:'bash1',search:true}})));
	await page.waitForFunction(() => !!document.querySelector('.bash-request-code'));
	assert.match(await card.locator('.bash-request-code').textContent(), /print\(11\)/);
	for (const [cmd, text, kind] of [
		['rg -n "目录" docs/a.md', '3:正文 **强调**\n7:第二条', 'search'],
		["python3 - <<'PY'\nprint('css ok')\nPY\nrg -n x src/a.ts", 'css ok\n299:const x = 1;', 'mixed'],
		['cat src/a.ts', 'import { randomUUID } from "node:crypto";', 'code'],
		['cat README.md', '# Heading\n\nReadable **document**', 'markdown'],
		['curl localhost', '{"id":9007199254740993,"items":[1,2,3]}', 'json'],
	]) {
		const messages = structuredClone(running);
		messages[1].content[0].argumentsText = JSON.stringify({ command: cmd });
		messages[2].content[0].text = text;
		socket.send(JSON.stringify({type:'snapshot',state:{...baseState,messages}}));
		await page.waitForFunction(({ command, output }) => document.querySelector('.bash-request-code')?.textContent === command && [...document.querySelectorAll('.bash-numbered-line code')].map(el => el.textContent).join('\n') === output, { command: cmd, output: text });
		assert.equal(await card.locator('.bash-formatted-output').count(), 0, 'Shell never uses Markdown/code rich rendering');
		assert.equal((await card.locator('.bash-numbered-line code').allTextContents()).join('\n'), text, 'raw output preserves every source character');
		assert.equal(await card.locator('.bash-response-card h1').count(), 0);
		assert.equal(await card.getByRole('button', {name:'原始输出', exact:true}).count(), 0);
		await card.screenshot({path:`/tmp/pi-raw-${kind}.png`});
		assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	}
	const mixedMessages = structuredClone(running);
	mixedMessages[1].content[0].argumentsText = JSON.stringify({command:'echo log; rg -n x src/a.ts'});
	mixedMessages[2].content[0].text = 'log one\nlog two\nlog three\nlog four\n' + [1,2,3,4].map(n => `${n}:const x${n} = ${n};`).join('\n');
	socket.send(JSON.stringify({type:'snapshot',state:{...baseState,messages:mixedMessages}}));
	await page.waitForFunction(() => document.querySelector('.bash-numbered-output')?.textContent.includes('log four'));
	const toggle = card.locator('.bash-response-card .bash-group-more');
	if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
	const collapsedText = await card.locator('.bash-numbered-output').textContent();
	await toggle.click();
	const expandedText = await card.locator('.bash-numbered-output').textContent();
	assert.notEqual(collapsedText, expandedText, 'expansion reveals all raw output');
	assert.equal(await card.locator('.bash-numbered-line').count(), 8);
	assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
	await toggle.click();
	assert.equal(await card.locator('.bash-numbered-output').textContent(), collapsedText);
	assert.equal(await card.locator('.bash-numbered-line').count(), 7);
	assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
	await card.screenshot({path:'/tmp/pi-compact-matches.png'});
	const pipelineMessages = structuredClone(running);
	pipelineMessages[1].content[0].argumentsText = JSON.stringify({command:'npm test 2>&1 | rg -n "Test Files|Tests" | head -3'});
	pipelineMessages[2].content[0].text = '3:> node --test\n25:> check:design\n33: Test Files 182 passed (182)';
	socket.send(JSON.stringify({type:'snapshot',state:{...baseState,messages:pipelineMessages}}));
	await card.locator('.bash-numbered-output').waitFor();
	assert.deepEqual(await card.locator('.bash-numbered-line code').allTextContents(), ['3:> node --test', '25:> check:design', '33: Test Files 182 passed (182)']);
	assert.equal(await card.locator('.bash-color-add').count(), 0, 'raw pipeline output keeps its source numbers and neutral text');
	// #167: successive model/tool cycles form one disclosure, not a wall of summaries.
	const cycles = [running[0], ...Array.from({length:13}, (_, i) => {
		const calls = [0,1].map(n => ({type:'toolCall', id:`cycle-${i}-${n}`, name:'bash', argumentsText:JSON.stringify({command:`echo cycle-${i}-${n}`})}));
		return [{id:`cycle-${i}`,role:'assistant',content:[{type:'thinking',thinking:`Check ${i}`,durationMs:1000}, ...calls]}, ...calls.map(call => ({id:`result-${call.id}`,role:'toolResult',toolCallId:call.id,content:[{type:'text',text:'ok'}]}))];
	}).flat()];
	socket.send(JSON.stringify({type:'snapshot',state:{...baseState,messages:cycles}}));
	await page.locator('.process-group-head').first().waitFor();
	assert.equal(await page.locator('.process-group').count(), 1, '13 command/thinking cycles share one group');
	const summary = page.locator('.process-group-head');
	// Codex-style header drops the command count (bash-group-codex-style); the #167
	// merge is verified by the single group above and the 26 expanded rows below.
	assert.match(await summary.textContent(), /运行了(?: \d+ 条)?命令|Ran (?:\d+ )?commands/);
	assert.equal(await page.locator('.bash-row:visible').count(), 0);
	for (const theme of ['light','dark']) for (const width of [1440,375]) {
		await page.setViewportSize({width,height:1000});
		await page.evaluate(value => { document.documentElement.dataset.appearance = value; document.documentElement.dataset.theme = value === 'dark' ? 'graphite' : 'warm'; }, theme);
		assert((await summary.boundingBox()).height < 48, 'completed activity occupies a compact summary');
		await page.locator('.process-group').screenshot({path:`/tmp/pi-issue167-${theme}-${width}.png`});
	}
	await summary.focus(); await page.keyboard.press('Enter');
	await page.locator('.bash-range-toggle').click();
	assert.equal(await page.locator('.bash-row:visible').count(), 26);
	const repeated = page.locator('[data-tool-call-id="cycle-0-1"]');
	await repeated.locator('.bash-row-head').click();
	const disclosure = repeated.locator('.bash-response-card button[aria-expanded]');
	await disclosure.waitFor();
	assert.equal(await repeated.locator('.bash-numbered-line').count(), 0);
	await disclosure.press('Enter');
	assert.equal(await repeated.locator('.bash-numbered-line').innerText(), 'ok');
	await disclosure.press('Enter');
	assert.equal(await repeated.locator('.bash-numbered-line').count(), 0);
	await page.locator('.process-group-head').click();
	assert.equal(await page.locator('.bash-row:visible').count(), 0);
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('pi:reveal-tool',{detail:{toolCallId:'cycle-12-1',search:true}})));
	await page.locator('[data-tool-call-id="cycle-12-1"] .bash-row-body').waitFor();
	assert.equal(await page.locator('.bash-row:visible').count(), 26);
	const failureId = 'failed-review';
	const failedCommand = 'cd /workspace && echo "i18n keys parity" && grep -n ' + 'locale_'.repeat(48);
	socket.send(JSON.stringify({type:'snapshot', state:{...baseState, messages:[running[0],
		{id:'failed-call',role:'assistant',content:[{type:'toolCall',id:failureId,name:'bash',argumentsText:JSON.stringify({command:failedCommand})}]},
		{id:'failed-result',role:'toolResult',toolCallId:failureId,isError:true,details:{exitCode:1},content:[{type:'text',text:'Checking translation keys'}]}
	]}}));
	await page.locator('.process-group-head').waitFor();
	await page.evaluate(id => window.dispatchEvent(new CustomEvent('pi:reveal-tool', {detail:{toolCallId:id}})), failureId);
	const failedCard = page.locator('[data-tool-call-id="failed-review"] .bash-shell-card');
	await failedCard.getByRole('button', {name:'复制报错'}).waitFor();
	assert.match(await page.locator('[data-tool-call-id="failed-review"] .bash-failure-icon').innerText(), /Failed.*退出码 1/);
	await failedCard.locator('.trace-command-source summary').click();
	for (const [width,theme] of [[375,'dark'],[1440,'light']]) {
		await page.setViewportSize({width,height:900});
		await page.evaluate(value => { document.documentElement.dataset.appearance = value; document.documentElement.dataset.theme = value === 'dark' ? 'graphite' : 'warm'; }, theme);
		assert(await failedCard.locator('.bash-request-code').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await failedCard.screenshot({path:`/tmp/pi-shell-failure-${theme}.png`});
	}
	assert.deepEqual(errors, []);
	console.log('PASS command preview, full expansion, output expansion, search reveal and responsive themes');
} finally {
	await browser?.close().catch(() => {});
	server?.kill('SIGTERM');
	await sleep(300);
	rmSync(root, { recursive: true, force: true });
}
