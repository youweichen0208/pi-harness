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

const port = 8964;
assert.equal(await portUp(port), false, `Port ${port} busy`);
const root = mkdtempSync(join(tmpdir(), 'pi-edit-live-'));
const cwd = join(root, 'workspace');
mkdirSync(cwd, { recursive: true });
writeFileSync(join(cwd, 'app.ts'), 'const value = "old";\n');

const running = [
 {id:'user',role:'user',content:[{type:'text',text:'Read the screenshot'}]},
 {id:'read',role:'assistant',content:[{type:'toolCall',id:'read1',name:'read',argumentsText:JSON.stringify({path:'scratch/preview.png'})}]},
 {id:'result',role:'toolResult',toolCallId:'read1',toolOutputUrl:'/api/tool-output?toolCallId=read1',content:[{type:'text',text:'Read image file [image/jpeg]\n[Image: original 3136x240, displayed at 2000x153. Multiply coordinates by 1.57 to map to original image.]'},{type:'image',dataUrl:'data:image/png;base64,' + readFileSync('build/icon.png').toString('base64')}]},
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

	// 读取不进命令组（2026-12 用户决定）：正文行级直接成行，没有组头可点。
	assert.equal(await page.locator('.process-group-head').count(), 0);
	await page.locator('.toolcall-read').waitFor();
	assert.equal(await page.locator('.toolcall-read').evaluate(el => el.closest('.tool-timeline') === null), true, 'read rows have no timeline line or completion dot');
	assert.equal(await page.locator('.process-group').count(), 0, 'a lone read renders outside any command group');
	assert.equal(await page.locator('.read-group > .tool-card-head > .change-card-toggle,.read-file-head').count(), 0, 'single read has no redundant nested rows');
	assert.equal(await page.locator('.toolcall-read .read-download,.toolcall-read .toolcall-output').count(), 0, 'image read hides full output download and redundant notice');
	assert.equal(await page.locator('.toolcall-read .tool-image-actions a').count(), 1);
	assert.equal(await page.locator('.toolcall-read-title code').textContent(), 'scratch/preview.png');
	assert.equal(await page.locator('.toolcall-read .toolcall-read-path').count(), 0, 'path appears only in the header');
	for (const theme of ['light', 'dark']) for (const width of [1440, 375]) {
		await page.setViewportSize({width, height:1000});
		await page.evaluate(value => document.documentElement.dataset.appearance = value, theme);
		const card = page.locator('.toolcall-read');
		await card.locator('.tool-result-image img').waitFor();
		assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'read card fits its available width');
		await card.screenshot({path:`/tmp/pi-read-card-${theme}-${width}.png`});
	}
	await page.locator('.toolcall-read .toolcall-read-head').click();
	assert.equal(await page.locator('.toolcall-read .toolcall-body').count(), 0);
	// 折叠态必须是一条 34px 的扁平行（和 bash/grep 行同款），不是卡片。
	const collapsed = await page.locator('.toolcall-read').evaluate(el => {
		const style = getComputedStyle(el);
		return { border: style.borderTopWidth, radius: style.borderRadius, height: el.getBoundingClientRect().height };
	});
	assert.equal(collapsed.border, '0px', 'collapsed read is a flat row, not a card');
	assert.equal(collapsed.radius, '0px', 'collapsed read has no card radius');
	assert(collapsed.height <= 40, `collapsed read row stays one line (got ${collapsed.height}px)`);
	await page.locator('.toolcall-read .toolcall-read-head').click();
	await page.locator('.toolcall-read .tool-result-image').waitFor();

	// --- 文本读取：耗时 + 最大展示行数 -------------------------------------
	const longText = Array.from({ length: 180 }, (_, index) => `\t\t\tconst line${index + 1} = ${index + 1};`).join('\n');
	phaseMessages = [
		{ id: 'user', role: 'user', content: [{ type: 'text', text: 'Read app.ts' }] },
		{ id: 'read', role: 'assistant', content: [{ type: 'toolCall', id: 'read1', name: 'read', argumentsText: JSON.stringify({ path: 'app.ts' }) }] },
		{ id: 'result', role: 'toolResult', toolCallId: 'read1', content: [{ type: 'text', text: longText }], durationMs: 120 },
	];
	await page.reload();
	assert.equal(await page.locator('.process-group-head').count(), 0);
	await page.locator('.toolcall-read').waitFor();
	assert.equal(await page.locator('.toolcall-read').evaluate(el => el.closest('.tool-timeline') === null), true, 'read rows have no timeline line or completion dot');
	assert.equal(await page.locator('.toolcall-read-card .toolcall-output-label').count(), 0, 'read content drops the model-only label');
	const readFrame = await page.locator('.toolcall-read-card').evaluate(el => { const style = getComputedStyle(el); return { border: style.borderTopWidth, radius: style.borderTopLeftRadius, headerBackground: getComputedStyle(el.querySelector('.read-card-head')).backgroundColor }; });
	assert.deepEqual(readFrame, { border: '1px', radius: '12px', headerBackground: 'rgb(255, 255, 255)' }, 'expanded read content uses the shared Tool Card shell');
	assert.equal(await page.locator('.toolcall-read-title code > svg').count(), 0, 'the path chip drops its duplicate file icon');
	assert.equal(await page.locator('.toolcall-code > .copy-btn').count(), 0, 'copy no longer floats over code');
	assert.equal(await page.locator('.read-card-head .tool-card-actions .copy-btn').count(), 1, 'copy lives in the header actions');
	const actionOrder = await page.locator('.read-card-head .tool-card-actions > button').evaluateAll(buttons => buttons.map(button => button.className));
	assert.deepEqual(actionOrder, ['toolcall-wrap', 'copy-btn', 'read-card-zoom']);
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.locator('.read-card-head .copy-btn').click();
	const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
	assert.match(clipboardText, /^const line1 = 1;/, 'header copy preserves the current source text');
	assert.equal(await page.locator('.toolcall-read-stats').count(), 0, 'successful read rows omit duration');
	const previewLines = async () => page.locator('.toolcall-read .toolcall-code .read-code-line').count();
	assert.equal(await previewLines(), 10, 'expanded read previews at most READ_PREVIEW_LINES lines');
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.locator('.msg-assistant').first().screenshot({ path: '/tmp/pi-read-no-timeline.png' });
	await page.locator('.toolcall-read .toolcall-output-more').click();
	assert.equal(await previewLines(), 180, 'the expand control reveals the whole file');
	// Tab-indented sources keep a 4-wide tab (not the browser default 8 that
	// pushed deeply nested code ~300px right), ligatures stay off, the header
	// row carries no action buttons, and the code has a line-number gutter.
	const codeStyle = await page.locator('.toolcall-read .toolcall-code .read-code-text').first().evaluate(el => { const s = getComputedStyle(el); return { tabSize: s.tabSize }; });
	const glyphLigatures = await page.locator('.toolcall-read .toolcall-code .read-code-text').first().evaluate(el => getComputedStyle(el).fontVariantLigatures);
	assert.equal(codeStyle.tabSize, '4', 'code preview uses tab-size 4');
	assert.equal(glyphLigatures, 'none', 'code preview renders literal characters, no ligatures');
	assert.equal(await page.locator('.toolcall-read .toolcall-read-actions, .toolcall-read .toolcall-read-chevron').count(), 0, 'read row has no action buttons or chevron');
	assert.equal(await page.locator('.toolcall-read .toolcall-code.numbered .read-code-num').count(), 180, 'line-number gutter matches expanded line count');
	// 默认软换行：长行不再被截断，容器不出现横向滚动；「换行」开关可切回横向滚动。
	assert.equal(await page.locator('.toolcall-read .toolcall-code.numbered.no-wrap').count(), 0, 'read preview wraps long lines by default');
	assert(await page.locator('.toolcall-read .toolcall-code.numbered').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'wrapped read preview has no horizontal overflow');
	await page.locator('.toolcall-read .read-card-head .toolcall-wrap').click();
	assert.equal(await page.locator('.toolcall-read .toolcall-code.numbered.no-wrap').count(), 1, 'wrap toggle switches to horizontal scrolling');
	await page.locator('.toolcall-read .read-card-head .toolcall-wrap').click();
	assert.equal(await page.locator('.toolcall-read .toolcall-code.numbered.no-wrap').count(), 0, 'wrap toggle switches back to soft-wrap');
	const previewText = (await page.locator('.toolcall-read .toolcall-code .read-code-text').first().textContent()) ?? '';
	assert(previewText.startsWith('const line1'), `read preview drops the indentation every line shares (got ${JSON.stringify(previewText.slice(0, 20))})`);
	await page.locator('.toolcall-read').screenshot({ path: '/tmp/pi-read-card-text.png' });
	await page.locator('.read-card-head .read-card-zoom').click();
	const zoomDialog = page.locator('.toolcall-zoom');
	await zoomDialog.waitFor();
	assert.equal(await zoomDialog.locator('.toolcall-read-card').evaluate(el => getComputedStyle(el).borderTopWidth), '0px', 'fullscreen does not nest another card frame');
	assert.equal(await zoomDialog.locator('.tool-card-actions .copy-btn').count(), 1, 'fullscreen keeps the header copy action');
	await page.keyboard.press('Escape');
	assert.equal(await page.locator('.toolcall-zoom').count(), 0, 'Escape closes fullscreen');

	// 嵌套长行的续行与首行代码起点对齐；切到横向滚动时不改变原始缩进。
	const nestedText = '\tconst accepted = await new Promise(resolve => {\n\t\tdisplay: { id: randomUUID(), target: "' + 'very-long-target-'.repeat(12) + '", purpose: a.purpose },\n\t});';
	phaseMessages = [
		{ id: 'user', role: 'user', content: [{ type: 'text', text: 'Read nested.mjs' }] },
		{ id: 'read', role: 'assistant', content: [{ type: 'toolCall', id: 'read1', name: 'read', argumentsText: JSON.stringify({ path: 'nested.mjs' }) }] },
		{ id: 'result', role: 'toolResult', toolCallId: 'read1', content: [{ type: 'text', text: nestedText }] },
	];
	await page.reload();
	const nestedCode = page.locator('.read-code-line').nth(1).locator('.read-code-text');
	await nestedCode.waitFor();
	const hanging = await nestedCode.evaluate(el => { const style = getComputedStyle(el); return { padding: parseFloat(style.paddingLeft), indent: parseFloat(style.textIndent), tabSize: style.tabSize }; });
	assert(hanging.padding > 0, `nested source keeps its own indent (${hanging.padding}px)`);
	assert(Math.abs(hanging.padding + hanging.indent) <= 0.5, `continuation uses the same hanging indent (${JSON.stringify(hanging)})`);
	assert.equal(hanging.tabSize, '4');
	await page.locator('.msg-assistant').first().screenshot({ path: '/tmp/pi-read-hanging-indent.png' });
	await page.locator('.read-card-head .toolcall-wrap').click();
	const unwrapped = await nestedCode.evaluate(el => { const style = getComputedStyle(el); return { padding: style.paddingLeft, indent: style.textIndent, whiteSpace: style.whiteSpace }; });
	assert.deepEqual(unwrapped, { padding: '0px', indent: '0px', whiteSpace: 'pre' }, 'horizontal-scroll mode keeps the original whitespace');

	// 长且不中断的文件名在标题内省略，不能把固定操作区挤出卡片。
	const longName = 'very-long-unbroken-segment-'.repeat(12) + 'final.ts';
	phaseMessages = [
		{ id: 'user', role: 'user', content: [{ type: 'text', text: 'Read a long filename' }] },
		{ id: 'read', role: 'assistant', content: [{ type: 'toolCall', id: 'read1', name: 'read', argumentsText: JSON.stringify({ path: `src/${longName}` }) }] },
		{ id: 'result', role: 'toolResult', toolCallId: 'read1', content: [{ type: 'text', text: 'const value = 1;\n' }] },
	];
	await page.reload();
	const longTitle = page.locator('.read-card-head strong');
	await longTitle.waitFor();
	assert.equal(await longTitle.textContent(), longName);
	for (const width of [1440, 375]) {
		await page.setViewportSize({ width, height: 1000 });
		const layout = await page.locator('.read-card-head').evaluate(el => {
			const title = el.querySelector('strong');
			const style = getComputedStyle(title);
			const card = el.closest('.tool-card').getBoundingClientRect();
			const actions = el.querySelector('.tool-card-actions').getBoundingClientRect();
			return { clipped: title.scrollWidth > title.clientWidth, overflow: style.overflow, ellipsis: style.textOverflow, wrap: style.whiteSpace, actionsFit: actions.left >= card.left && actions.right <= card.right + 1, cardRight: card.right, viewport: innerWidth, pageWidth: document.documentElement.scrollWidth };
		});
		assert(layout.clipped, `long filename is clipped inside its own flex item at ${width}px`);
		assert.deepEqual({ overflow: layout.overflow, ellipsis: layout.ellipsis, wrap: layout.wrap }, { overflow: 'hidden', ellipsis: 'ellipsis', wrap: 'nowrap' });
		assert(layout.actionsFit, `header actions stay inside the card at ${width}px`);
		assert(layout.cardRight <= layout.viewport + 1 && layout.pageWidth <= layout.viewport + 1, `long Read filename causes no horizontal page overflow at ${width}px`);
	}
	await page.locator('.toolcall-read-card').screenshot({ path: '/tmp/pi-read-long-name-mobile.png' });
	await page.setViewportSize({ width: 1440, height: 1000 });

	// Markdown 使用同一 Tool Card，正文不重复边框，原文切换仍可用。
	phaseMessages = [
		{ id: 'user', role: 'user', content: [{ type: 'text', text: 'Read resume.md' }] },
		{ id: 'read', role: 'assistant', content: [{ type: 'toolCall', id: 'read1', name: 'read', argumentsText: JSON.stringify({ path: 'references/resume.md' }) }] },
		{ id: 'result', role: 'toolResult', toolCallId: 'read1', content: [{ type: 'text', text: '# Resume approval\n\nUse this guide for Feature and Complex changes.\n\n## Record the decision\n\nKeep approval in the existing change document.' }] },
	];
	await page.reload();
	await page.locator('.toolcall-read .toolcall-markdown .md h1').waitFor();
	assert.equal(await page.locator('.toolcall-read-card .toolcall-output-label').count(), 0);
	const outerMarkdownCard = await page.locator('.toolcall-read-card').evaluate(el => { const style = getComputedStyle(el); return { border: style.borderTopWidth, radius: style.borderTopLeftRadius, headerBackground: getComputedStyle(el.querySelector('.read-card-head')).backgroundColor }; });
	assert.deepEqual(outerMarkdownCard, { border: '1px', radius: '12px', headerBackground: 'rgb(255, 255, 255)' });
	assert.deepEqual(await page.locator('.read-card-head .tool-card-actions > button').evaluateAll(buttons => buttons.map(button => button.className)), ['toolcall-md-toggle', 'copy-btn', 'read-card-zoom']);
	const markdownFrame = await page.locator('.toolcall-read-card .toolcall-markdown').evaluate(el => { const style = getComputedStyle(el); return { border: style.borderTopWidth, radius: style.borderTopLeftRadius, background: style.backgroundColor }; });
	assert.deepEqual(markdownFrame, { border: '0px', radius: '0px', background: 'rgba(0, 0, 0, 0)' }, 'Markdown content has no inner frame');
	assert.equal(await page.locator('.read-card-head .toolcall-md-toggle').count(), 1, 'Markdown source toggle stays available');
	assert.equal(await page.locator('.read-card-head .read-card-zoom').count(), 1, 'zoom stays available');
	await page.locator('.msg-assistant').first().screenshot({ path: '/tmp/pi-read-tool-card-markdown.png' });
	await page.evaluate(() => document.documentElement.dataset.appearance = 'dark');
	await page.waitForTimeout(200);
	assert.equal(await page.locator('.read-card-head').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(35, 38, 44)', 'Read uses the dark body background for its header');
	await page.locator('.toolcall-read-card').screenshot({ path: '/tmp/pi-read-tool-card-dark.png' });
	await page.setViewportSize({ width: 375, height: 1000 });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Read card and actions fit a narrow viewport');
	await page.locator('.toolcall-read-card').screenshot({ path: '/tmp/pi-read-tool-card-mobile.png' });
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.locator('.read-card-head .toolcall-md-toggle').click();
	assert.match(await page.locator('.toolcall-read-card > pre').innerText(), /# Resume approval/);
	// 纯文本回退（Markdown 源码、.ps1/.log 等无高亮扩展名的读取）铺在卡片底上，
	// 不继承命令输出的深色「终端岛」，否则白卡里会挖出一块黑底。
	const rawSource = await page.locator('.toolcall-read-card > pre').evaluate(el => {
		const style = getComputedStyle(el);
		return { background: style.backgroundColor, surface: getComputedStyle(el.closest('.tool-card')).backgroundColor };
	});
	assert.deepEqual(rawSource, { background: 'rgba(0, 0, 0, 0)', surface: 'rgb(255, 255, 255)' }, 'raw source sits on the card surface, not the dark command island');
	await page.locator('.toolcall-read-card').screenshot({ path: '/tmp/pi-read-raw-source.png' });

	assert.deepEqual(errors, []);
	console.log('PASS unified Tool Card: Read source/copy/fullscreen, Markdown, hanging indents, dark and narrow layouts');
} finally {
	await browser?.close().catch(() => {});
	server?.kill('SIGTERM');
	await sleep(300);
	rmSync(root, { recursive: true, force: true });
}
