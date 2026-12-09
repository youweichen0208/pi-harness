import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { playgroundFixture } from './lib/playground-fixture.mjs';
const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({executablePath:CHROME_PATH});
	const page = await browser.newPage({viewport:{width:1440,height:1000}});
	const output = JSON.stringify({workspace:{id:'fixture',name:'pi-harness'},sources:Array.from({length:8},(_,i)=>({id:`repo:${i}`,name:`Repository ${i}`}))});
	// Native extension calls use the Edit/Write disclosure layout.
	const messages = [{id:'u',role:'user',timestamp:1,content:[{type:'text',text:'分析项目来源'}]},{id:'a',role:'assistant',timestamp:2,content:[{type:'toolCall',id:'sources',name:'fixture_new_tool',argumentsText:'{"action":"get"}'}]},{id:'r',role:'toolResult',toolCallId:'sources',toolName:'fixture_new_tool',timestamp:3,durationMs:50,content:[{type:'text',text:output}]}];
	let base, running = false;
	await page.routeWebSocket(/\/ws(?:\?|$)/,route=>{const upstream=route.connectToServer();route.onMessage(w=>upstream.send(w));upstream.onMessage(w=>{const m=JSON.parse(String(w));if(m.type==='snapshot'||m.type==='snapshot_delta'){base={...base,...m.state};route.send(JSON.stringify({type:'snapshot',state:{...base,piConfigured:true,isStreaming:running,messages,streamingMessage:null,taskProgress:null}}));}else route.send(w);});});
	await page.goto(`${fixture.base}/?token=${fixture.token}`);
	const card=page.locator('.transcript-tool');
	await card.waitFor();
	for (const appearance of ['light', 'dark']) {
		await page.evaluate(mode => {document.documentElement.dataset.appearance = mode; document.documentElement.dataset.theme = mode === 'light' ? 'warm' : 'graphite';}, appearance);
		assert.equal(await card.locator('.change-verb').evaluate(el => getComputedStyle(el).color),
			await card.evaluate(el => { const probe = document.createElement('i'); probe.style.color = 'var(--chat-tool-text)'; el.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; }));
	}
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	assert.equal(await card.locator('.change-verb').textContent(), 'fixture_new_tool');
	assert.equal(await card.locator('.change-card-toggle code').textContent(),'get');
	const nameBox = await card.locator('.change-verb').boundingBox();
	const actionBox = await card.locator('.change-card-toggle code').boundingBox();
	assert(actionBox.x >= nameBox.x + nameBox.width && actionBox.y < nameBox.y + nameBox.height);
	assert.equal(await card.locator('.change-card-toggle').getAttribute('aria-expanded'), 'false');
	assert.equal(await card.evaluate(el => getComputedStyle(el).borderLeftWidth), '0px');
	await card.locator('.change-card-toggle').press('Enter');
	assert(await card.locator('.hljs-attr').count()>0);
	const toggle=card.locator('.toolcall-output-more');
	assert.equal(await toggle.getAttribute('aria-expanded'),'false');
	assert(!await card.locator('pre').last().textContent().then(text=>text.includes('Repository 7')));
	await toggle.click();
	assert.match(await card.locator('.toolcall-output pre').innerText(),/Repository 7/);
	await toggle.press('Enter');
	const downloadEvent=page.waitForEvent('download');
	await card.locator('.tool-card-head').getByRole('button',{name:'下载完整输出',exact:true}).click();
	const download=await downloadEvent;
	assert.equal(download.suggestedFilename(),'tool-output.json');
	assert.equal(readFileSync(await download.path(),'utf8'),output);
	await page.screenshot({path:'tests/scratch/tool-card-light.png'});
	await page.evaluate(()=>document.documentElement.setAttribute('data-appearance','dark'));
	await page.screenshot({path:'tests/scratch/tool-card-dark.png'});
	await page.setViewportSize({width:390,height:844});
	assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
	await page.screenshot({path:'tests/scratch/tool-card-mobile.png'});
	messages[1].content[0].name = messages[2].toolName = 'session_request_history';
	messages[1].content[0].argumentsText = '{"limit":3000}';
	messages[2].content[0].text = ['Request source reference only. '.repeat(24), ...Array.from({length:55}, (_, i) => 'Entry ' + i)].join('\n');
	await page.reload();
	const history = card.getByRole('button', {name:'读取请求历史'});
	assert.equal(await card.locator('.toolcall-status').count(), 0);
	await history.press('Enter');
	assert.equal(await card.locator('.toolcall-status').count(), 0);
	const preview = card.locator('.toolcall-output pre');
	assert.equal(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
	assert.equal(await preview.evaluate(el => getComputedStyle(el).lineHeight), '20px');
	for (const [theme, width] of [['light',1440], ['dark',390]]) {
		await page.setViewportSize({width, height:900});
		await page.evaluate(theme => document.documentElement.dataset.appearance = theme, theme);
		assert.equal(await preview.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
		assert.equal(await card.locator('.change-card-body .toolcall-output-label').count(), 0);
		await card.screenshot({path:`tests/scratch/request-history-${theme}.png`});
	}
	await card.locator('.tool-card-footer').click();
	assert.match(await preview.innerText(), /Entry 54/);
	messages[2].isError = true;
	messages[2].content[0].text = '{"error":"Revision conflict","revision":6,"active":true}';
	await page.reload();
	const errorToggle = card.locator('.change-card-toggle');
	if (await errorToggle.getAttribute('aria-expanded') === 'false') await errorToggle.click();
	assert.equal(await card.locator('.tool-output-error').innerText(), 'Revision conflict');
	assert.equal(await card.locator('.toolcall-output-more').count(), 0);
	for (const [appearance, expected] of [
		['light', ['rgb(152, 104, 1)', 'rgb(80, 115, 47)', 'rgb(152, 104, 1)', 'rgb(47, 111, 158)', 'rgb(174, 65, 65)']],
		['dark', ['rgb(145, 196, 245)', 'rgb(163, 211, 173)', 'rgb(232, 190, 128)', 'rgb(211, 180, 243)', 'rgb(239, 146, 146)']],
	]) {
		await page.evaluate(mode => {document.documentElement.dataset.appearance = mode; document.documentElement.dataset.theme = mode === 'light' ? 'warm' : 'graphite';}, appearance);
		const colors = await Promise.all(['.hljs-attr', '.hljs-string', '.hljs-number', '.hljs-literal', '.tool-output-error'].map(selector =>
			card.locator(selector).first().evaluate(el => getComputedStyle(el).color)));
		assert.deepEqual(colors, expected);
	}
	delete messages[2].isError;
	messages[1].content[0].name = messages[2].toolName = 'engineering_todo';
	messages[1].content[0].argumentsText = '{"action":"get"}';
	const todoTitle = '检查 server/app/services/' + 'composition_images_'.repeat(8) + '.py 及其测试';
	messages[2].content[0].text = JSON.stringify({ items: [{ id: 'one', title: todoTitle, status: 'completed' }] });
	await page.reload();
	await card.locator('.todo-action-label').waitFor();
	assert.equal(await card.locator('.toolcall-status').count(), 0);
	await card.getByRole('button', { name: /查看待办清单/ }).press('Enter');
	assert.equal(await card.locator('.toolcall-status').count(), 0);
	for (const appearance of ['light', 'dark']) {
		await page.evaluate(mode => {document.documentElement.dataset.appearance = mode; document.documentElement.dataset.theme = mode === 'light' ? 'warm' : 'graphite';}, appearance);
		assert.equal(await card.locator('.change-verb').evaluate(el => getComputedStyle(el).color),
			await card.evaluate(el => { const probe = document.createElement('i'); probe.style.color = 'var(--chat-tool-text)'; el.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; }));
	}
	assert.equal(await card.locator('.task-outcomes li').innerText(), todoTitle);
	assert.equal(await card.evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
	for (const width of [1280, 375]) {
		await page.setViewportSize({ width, height: 844 });
		const list = card.locator('.task-outcomes');
		await page.waitForFunction(() => {
			const row = document.querySelector('.todo-tool-row');
			return Math.abs(row.querySelector('.task-outcomes').getBoundingClientRect().x - row.querySelector('.change-state').getBoundingClientRect().x) < 1;
		});
		assert(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	}
	assert.equal(await card.locator('.toolcall-body details, .toolcall-args, .toolcall-output').count(), 0);
	messages[2].content[0].text = output;
	messages[1].content[0].name = 'compress';
	messages[2].toolName = 'compress';
	messages[2].content[0].truncated = true;
	await page.reload();
	await card.locator('.change-card-toggle').click();
	await page.locator('.toolcall-output').waitFor();
	assert.equal(await card.getByRole('button',{name:'下载完整输出',exact:true}).count(),0);
	assert.equal(await card.evaluate(el => getComputedStyle(el).borderLeftWidth), '1px');
	assert.match(await card.locator('.change-verb').innerText(), /compress/i);
	// Knowledge tools stay as quiet Thinking-style status rows in the same transcript renderer.
	const knowledgeCalls = [
		['knowledge_sources', {}], ['source_list', { sourceId: 'repo' }],
		['source_read', { sourceId: 'repo', path: 'src/main.ts' }],
		['source_search', { sourceId: 'repo', query: 'main' }],
		['knowledge_investigate', { tasks: [{ question: 'Verify the source' }] }],
		['knowledge_write', { path: 'notes/verified.md', text: '# Verified knowledge' }],
		['source_report', { findings: [{ finding: 'Verified', evidenceIds: ['ev_1'] }] }],
	];
	for (const [name, args] of knowledgeCalls) {
		messages[1].content.push({ type: 'toolCall', id: name, name, argumentsText: JSON.stringify(args) });
		messages.push({ id: name + '-result', role: 'toolResult', toolCallId: name, toolName: name, content: [{ type: 'text', text: output }] });
	}
	await page.setViewportSize({width:1440,height:1000});
	await page.reload();
	await page.locator('.knowledge-group').waitFor();
	assert.equal(await page.locator('.knowledge-group').count(), 1);
	assert.equal(await page.locator('.knowledge-group > button').getAttribute('aria-expanded'), 'false');
	assert.equal(await page.locator('.knowledge-tool').first().isVisible(), false);
	await page.locator('.knowledge-group > button').click();
	await page.locator('.knowledge-tool').first().waitFor();
	assert.equal(await page.locator('.knowledge-tool').count(), knowledgeCalls.length);
	assert.equal(await page.locator('.transcript-tool').count(), 1, 'non-knowledge generic tools keep their cards');
	for (const [name] of knowledgeCalls) {
		const tool = page.locator(`[data-tool-call-id="${name}"]`);
		await tool.waitFor();
		assert(await tool.evaluate(el => el.classList.contains('thinking') && el.classList.contains('knowledge-tool')), name);
		assert.equal(await tool.locator('.thinking-label').getAttribute('title'), name);
		assert(!/source_|knowledge_/.test(await tool.innerText()), 'shows a readable action instead of an internal tool name');
		assert.equal(await tool.evaluate(el => getComputedStyle(el).marginBottom), '0px');
		assert.equal(await tool.getByRole('button').count(), 0, `${name} has no expansion or inspection action`);
		assert.equal(await tool.locator('.toolcall-parameters,.toolcall-output,.tool-output-download-link,pre').count(), 0, `${name} hides parameters and output`);
		assert(!(await tool.innerText()).includes('Repository 0'), `${name} does not expose its result`);
		assert.equal(await tool.evaluate(el => getComputedStyle(el).borderLeftWidth), '0px', name);
	}
	await page.screenshot({path:'tests/scratch/knowledge-tool-rows.png'});
	await page.setViewportSize({width:390,height:844});
	assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
	// Separate assistant turns reproduce #203, rather than only testing adjacent blocks.
	messages.splice(1, messages.length - 1, ...knowledgeCalls.flatMap(([name, args], i) => [
		{ id: 'a-' + name, role: 'assistant', timestamp: i + 2, content: [{ type: 'toolCall', id: name, name, argumentsText: JSON.stringify(args) }] },
		{ id: 'r-' + name, role: 'toolResult', toolCallId: name, toolName: name, isError: i === 3, content: [{ type: 'text', text: output }] },
	]));
	for (const lang of ['zh', 'en']) {
		await page.evaluate(lang => localStorage.setItem('pi-harness:lang', lang), lang);
		await page.reload();
		await page.locator('.knowledge-group').waitFor();
	assert.equal(await page.locator('.knowledge-group').count(), 1);
	assert.equal(await page.locator('.knowledge-group > button').getAttribute('aria-expanded'), 'true');
	assert.equal(await page.locator('.knowledge-tool').first().isVisible(), true);

	await page.locator('.knowledge-tool').first().waitFor();
		assert.equal(await page.locator('.knowledge-tool').first().locator('.thinking-label').innerText(), lang === 'zh' ? '查看知识来源' : 'View knowledge sources');
		assert.match(await page.locator('.knowledge-tool.err').innerText(), /Failed|执行失败/);
		await page.locator('.knowledge-group > button').click();
		assert.match(await page.locator('.knowledge-group > button').innerText(), /Failed|执行失败/);
		await page.evaluate(() => window.dispatchEvent(new CustomEvent('pi:reveal-tool', { detail: { toolCallId: 'source_search' } })));
		await page.locator('.knowledge-tool.err').waitFor();
		assert.equal(await page.locator('.knowledge-group > button').getAttribute('aria-expanded'), 'true');
		for (const width of [1440, 390]) {
			await page.setViewportSize({ width, height: 1000 });
			for (const theme of ['light', 'dark']) {
				await page.evaluate(theme => document.documentElement.setAttribute('data-appearance', theme), theme);
				const boxes = await page.locator('.knowledge-tool').evaluateAll(nodes => nodes.map(node => {
					const rect = node.getBoundingClientRect();
					return { top: rect.top, bottom: rect.bottom, height: rect.height };
				}));
				for (let i = 1; i < boxes.length; i++) {
					assert(boxes[i].top - boxes[i - 1].bottom <= 10.5, 'knowledge steps do not stack extra margins');
				}
				assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
				await page.screenshot({ path: `tests/scratch/knowledge-${lang}-${width}-${theme}.png` });
			}
		}
	}
	running = true;
	messages.splice(0, messages.length, {id:'running-user',role:'user',content:[{type:'text',text:'Check status layout'}]}, {id:'running-tool',role:'assistant',content:[{type:'toolCall',id:'long-name',name:'diagnostic_'.repeat(20),argumentsText:'{}'}]});
	for (const lang of ['zh', 'en']) {
		await page.evaluate(lang => localStorage.setItem('pi-harness:lang', lang), lang);
		await page.reload();
		const status = page.locator('.toolcall-status');
		await status.waitFor();
		for (const width of [1440, 390]) {
			await page.setViewportSize({width,height:900});
			const layout = await status.evaluate(el => ({display:getComputedStyle(el).display,gap:getComputedStyle(el).gap,width:el.getBoundingClientRect().width}));
			assert(['flex', 'inline-flex'].includes(layout.display)); assert.equal(layout.gap, '6px'); assert(layout.width > 20);
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
		}
	}
	console.log('PASS action, JSON highlight, expansion, raw download, knowledge status rows, dark and mobile');
} finally {await browser?.close();await fixture.stop();}
