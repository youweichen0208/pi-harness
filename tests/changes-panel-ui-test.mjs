import { openTool } from "./lib/chat-actions.mjs";
import { stopFixtureServer } from "./lib/isolated-server.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
import { historyFixture } from "./lib/omp-history-fixture.mjs";
/** 35a: real browser + isolated Git repository, deterministic OMP transcript. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { scrubHostEnv, testEnv } from "./lib/test-env.mjs";
import { contrastRatios } from "./lib/contrast.mjs";
scrubHostEnv();
const port = 8999;
assert.equal(await portUp(port), false, `Port ${port} busy`);
const root = mkdtempSync(join(tmpdir(), 'pi-changes-'));
const cwd = join(root, 'workspace'); mkdirSync(cwd);
const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
git('init', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
writeFileSync(join(cwd, 'app.ts'), Array.from({length: 120}, (_, n) => `const value${n} = "old";`).join('\n')+'\n'); git('add', '.'); git('commit', '-m', 'initial');
git('checkout', '-b', 'feature');
writeFileSync(join(cwd, 'app.ts'), Array.from({length: 120}, (_, n) => `const value${n} = "${n === 5 || n === 25 ? 'new' : 'old'}";`).join('\n')+'\n'); git('commit', '-am', 'edit');
writeFileSync(join(cwd, 'untracked.txt'), 'new file\n');
const messages = [
	{ id:'user', role:'user', content:[{type:'text',text:'Update the application'}] },
	{ id:'intro', role:'assistant', content:[{type:'text',text:'先检查应用配置。'}] },
	{ id:'cmd', role:'assistant', content:[{type:'toolCall',id:'bash1',name:'bash',argumentsText:JSON.stringify({command:'git status --short'})}] },
	{ id:'cmd-result', role:'toolResult',toolCallId:'bash1',content:[{type:'text',text:'app.ts'}] },
	{ id:'edit',role:'assistant',content:[{type:'toolCall',id:'edit1',name:'edit',argumentsText:JSON.stringify({path:'app.ts',oldText:'const value5 = "old";',newText:'const value5 = "new";'})}] },
	{ id:'edit-result',role:'toolResult',toolCallId:'edit1',details:{diff:'-6 const value5 = "old";\n+6 const value5 = "new";',firstChangedLine:6},content:[] },
	{ id:'answer',role:'assistant',timestamp:Date.now(),content:[{type:'text',text:'Updated the configuration in app.ts.'}] },
];
let server, browser, snapshot, socket, upstreamSocket, forceNotRepo = false, regenerated;
try {
	const fixture = historyFixture(root, "changes-ui", [{ cwd, messages: [{ role: "user", content: messages[0].content, timestamp: Date.now() }] }]);
	server = spawn(process.execPath,['dist/server/index.js'],{env:{...testEnv(),PORT:String(port),PI_WEB_CWD:cwd,...fixture},stdio:['ignore','pipe','pipe']});
	let log=''; server.stdout.on('data', data=>log+=data); server.stderr.on('data',data=>log+=data);
	for(let n=0;n<100&&!await portUp(port);n++) await sleep(100); assert(await portUp(port),log);
	browser=await chromium.launch({executablePath:CHROME_PATH});
	const page=await browser.newPage({viewport:{width:1440,height:1000}}); page.setDefaultTimeout(10000);
	await page.addInitScript(() => sessionStorage.setItem("pi-web-client-id", "changes-ui"));
	const ready = Promise.withResolvers();
	const errors=[]; page.on('pageerror',error=>errors.push(error.message));
	await page.routeWebSocket('**/ws',route=>{
		socket = route; const upstream=route.connectToServer(); upstreamSocket = upstream; route.onMessage(wire=>{ const message = JSON.parse(String(wire)); if (message.type === 'edit_message') { regenerated = message; return; } upstream.send(wire); });
		upstream.onMessage(wire=>{
			const msg=JSON.parse(String(wire));
			if (msg.type === 'snapshot' && msg.state.omp?.ready) ready.resolve();
			if (msg.type === 'snapshot' && msg.state.errorMessage) ready.reject(Error(msg.state.errorMessage));
			if(msg.type==='snapshot') Object.assign(msg.state,{messages,isStreaming:false,omp: projectedOmp(msg.state, { todos: [{ phase: 'Update', text: 'Edit', status: 'completed' }] })});
			if (msg.type === 'snapshot') snapshot = structuredClone(msg);
			if (forceNotRepo && msg.type === 'scm_data' && msg.kind === 'status') Object.assign(msg, { notRepo: true, files: [], branches: [] });

			if(msg.type!=='snapshot_delta') route.send(JSON.stringify(msg));
		});
	});
	await page.goto(`http://localhost:${port}`);
	await Promise.race([ready.promise, new Promise((_, reject) => setTimeout(() => reject(Error('OMP history unavailable')), 30000).unref())]);
	await page.locator('.change-summary').waitFor();
	assert.equal(await page.locator('.change-summary').count(), 1);
	const summary = page.locator('.change-summary-toggle');
	assert.match(await summary.innerText(), /\+1\s*−1/);
	await summary.click();
	assert.equal(await page.locator('.change-summary-file').count(), 0);
	await summary.click();
	// One finished group contains the command and the applied diff. Expose
	// each independently and keep the per-turn Review link in reach.
	const group = page.locator('.execution-head > .execution-summary');
	assert.equal(await group.getAttribute('aria-expanded'), 'false');
	assert.match(await group.innerText(), /Ran commands, edited files/);
	assert.equal(await page.locator('.execution-tool').count(), 0);
	const edit = await openTool(page, 'edit1');
	assert.equal(await group.getAttribute('aria-expanded'), 'true');
	assert.equal(await page.locator('.execution-tool').count(), 2);
	assert.equal(await edit.locator('.execution-file .changes-line').count(), 2);
	assert.equal(await edit.locator('.execution-file .changes-line.add .changes-line-number').innerText(), '6');
	const command = page.locator('.execution-tool[data-tool-name=bash]');
	assert.equal(await command.locator('.execution-disclosure').getAttribute('aria-expanded'), 'false');
	assert.match(await command.locator('.execution-command').innerText(), /git status/);
	await command.locator('.execution-disclosure').click();
	assert.match(await command.locator('.execution-details').innerText(), /app.ts/);
	await group.click();
	assert.equal(await page.locator('.execution-tool').count(), 0);
	await group.click();
	assert.equal(await edit.locator('.execution-file .changes-line').count(), 2, 'manual expansion survives group collapse');
	// Reference redesign: both appearances and compact layouts keep real content reachable.
	mkdirSync('tests/scratch', { recursive: true });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	for (const appearance of ['light', 'dark']) {
		await page.evaluate(value => document.documentElement.dataset.appearance = value, appearance);
		for (const width of [1440, 1000, 390]) {
			await page.setViewportSize({ width, height: 1000 });
			assert(await page.locator('.change-summary .change-summary-file').isVisible());
			assert(await page.locator('.inputbox textarea').isVisible());
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal page overflow');
			await sleep(350);
			await page.screenshot({ path: `tests/scratch/redesign-${appearance}-${width}.png` });
		}
	}
	for (const theme of ['warm', 'mist', 'sage', 'oat', 'graphite']) {
		await page.evaluate(value => { document.documentElement.dataset.theme = value; document.documentElement.dataset.appearance = value === 'graphite' ? 'dark' : 'light'; }, theme);
		for (const selector of ['.change-counts .add', '.change-counts .del', '.change-summary > header button']) {
			const results = await contrastRatios(page, selector);
			assert(results.length > 0, `missing contrast fixture: ${selector}`);
			for (const result of results) assert(result.ratio >= 4.5, `${theme} ${selector}: ${JSON.stringify(result)}`);
		}
	}
	await page.evaluate(() => { document.documentElement.dataset.theme = 'warm'; document.documentElement.dataset.appearance = 'light'; });
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.locator('.change-summary .change-summary-file').click();
	await page.locator('.changes-panel .changes-line.add .hljs-string', { hasText: 'new' }).first().waitFor();
	assert.equal(await page.locator('.changes-panel .changes-line mark').count(), 0, 'issue #181 uses full-line syntax color without word-level marks');
	assert.match(await page.locator('.changes-panel .changes-line.add code').first().textContent(), /const value5 = "new";/);
	assert.equal(await page.locator('.change-summary .change-summary-file.selected').count(),1);
	await page.locator('.app.left-collapsed').waitFor();
	let box = await page.locator('.changes-panel').boundingBox();
	const chat = await page.locator('.main .messages:visible').boundingBox();
	assert(Math.abs(box.x - chat.x - chat.width) < 2 && box.width >= 650, 'Review docks beside the chat');
	assert.equal(Math.round(box.x + box.width), 1428, 'Review has a 12px outer gutter');
	const list = page.locator('.changes-panel').getByRole('button', {name:'文件列表', exact:true});
	assert.equal(await list.getAttribute('aria-pressed'), 'true');
	await list.click();
	assert.equal(await page.locator('.changes-files').count(), 0);
	await list.click();
	assert.equal(await page.locator('.changes-files .selected').count(),1);
	await page.locator('.review-scope select').selectOption('branch');
	await page.locator('.changes-panel .changes-gap').first().waitFor();
	assert.equal(await page.locator('.changes-panel .changes-line.add').count(),2);
	const lines = page.locator('.changes-panel .changes-line');
	assert.equal(await page.locator('.changes-panel .changes-line.context .changes-line-sign').count(), 0, 'unchanged lines have no sign');
	for (const [kind, label, sign] of [['add', '新增', '+'], ['del', '删除', '−']]) {
		const marker = page.locator(`.changes-panel .changes-line.${kind}`).first().getByRole('img', { name: label });
		// The diff defers offscreen layout with content-visibility: auto.
		// A marker can have a role and textContent before it has visible text.
		await page.waitForFunction(kind => {
			const el = document.querySelector(`.changes-panel .changes-line.${kind} .changes-line-sign`);
			return el?.checkVisibility({ contentVisibilityAuto: true }) && el.innerText.length > 0;
		}, kind);
		assert.equal(await marker.innerText(), sign);
		assert.equal(await marker.evaluate(el => getComputedStyle(el).userSelect), 'none');
	}
	assert(await lines.evaluateAll(rows => new Set(rows.map(row => row.querySelector('code').getBoundingClientRect().left)).size === 1),
		'context, additions and deletions share the same code column');
	await page.locator('.changes-panel .changes-gap').first().click();
	assert((await page.locator('.changes-panel .changes-line.context').count())>10);
	while (await page.locator('.changes-panel .changes-gap').count()) await page.locator('.changes-panel .changes-gap').first().click();
	await page.locator('.changes-diffs').evaluate(el=>el.scrollTop=0);
	await page.locator('.changes-panel').focus(); await page.keyboard.press('j'); await page.keyboard.press('j');
	const afterNext = await page.locator('.changes-diffs').evaluate(el=>el.scrollTop); assert(afterNext > 0);
	await page.keyboard.press('k'); assert((await page.locator('.changes-diffs').evaluate(el=>el.scrollTop)) < afterNext);
	await page.locator('.review-scope select').selectOption('work');
	await page.locator('.changes-file-head .chat-file-name',{hasText:'untracked.txt'}).waitFor();
	await page.setViewportSize({ width: 420, height: 850 });
	assert(await page.locator('.changes-toolbar').evaluate(toolbar => {
		const scope = toolbar.querySelector('.review-scope').getBoundingClientRect();
		const close = toolbar.querySelector(':scope > button:last-child').getBoundingClientRect();
		const totals = toolbar.querySelector('.review-totals').getBoundingClientRect();
		return close.top < scope.bottom && totals.top >= scope.bottom && toolbar.scrollWidth <= toolbar.clientWidth;
	}), 'narrow toolbars keep controls together above the line counts');
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.getByRole('button',{name:'在改动里搜索',exact:true}).click();
	await page.getByRole('textbox',{name:'在改动里搜索',exact:true}).fill('missing-query');
	assert.equal(await page.locator('.changes-file').count(),0);
	await page.getByRole('button',{name:'在改动里搜索',exact:true}).click();
	assert.equal(await page.locator('.changes-file').count(),1, 'closing the search toolbar also removes its filter');
	await page.getByRole('button',{name:'在改动里搜索',exact:true}).click();
	await page.getByRole('textbox',{name:'在改动里搜索',exact:true}).fill('missing-query');
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	assert(await page.locator('.inputbox textarea').evaluate(el => el === document.activeElement));
	await page.locator('.review-scope select').selectOption('turn');
	await page.locator('.changes-panel .changes-line.add .hljs-string', { hasText: 'new' }).first().waitFor();
	assert.equal(await page.locator('.changes-panel .changes-line mark').count(), 0, 'issue #181 uses full-line syntax color without word-level marks');
	assert.match(await page.locator('.changes-panel .changes-line.add code').first().textContent(), /const value5 = "new";/);
	await page.screenshot({path:join(root, 'wide.png')});
	await page.setViewportSize({width:820,height:850});
	box=await page.locator('.changes-panel').boundingBox();
	assert.equal(box.width,700); assert.equal(Math.round(box.x+box.width),820);
	await page.screenshot({path:join(root, 'drawer.png')});
	await page.setViewportSize({width:1440,height:1000});
	await page.keyboard.press('Meta+d'); await page.locator('.changes-panel').waitFor({state:'detached'});
	await page.locator('.app.left-collapsed').waitFor({state:'detached'});
	await page.keyboard.press('Meta+d'); await page.locator('.changes-panel').waitFor();
	await page.evaluate(()=>document.documentElement.dataset.appearance='dark');
	await page.screenshot({path:join(root, 'dark.png')});
	const regenerate = page.locator('.reply-actions').filter({has: page.getByRole('button',{name:'重新生成',exact:true})});
	await regenerate.getByRole('button',{name:'重新生成',exact:true}).click();
	for (let n=0;n<20&&!regenerated;n++) await sleep(25);
	assert.equal(regenerated?.text, 'Update the application'); assert.equal(regenerated?.messageId, 'user');
	// Manual sidebar choice overrides automatic restoration.
	await page.locator('.project-panel-toggle').click();
	await page.locator('.app.left-collapsed').waitFor({state:'detached'});
	await page.keyboard.press('Meta+d'); await page.locator('.changes-panel').waitFor({state:'detached'});
	assert.equal(await page.locator('.app.left-collapsed').count(),0);
	await page.keyboard.press('Meta+d'); await page.locator('.changes-panel').waitFor();
	// Running changes append immediately and large files start collapsed.
	snapshot.state.isStreaming = true;
	const content = Array.from({length:401},(_,n)=>`line ${n}`).join('\n');
	const diff = content.split('\n').map((line,i) => '+'+(i+1)+' '+line).join('\n');
	snapshot.state.messages.push(
		{id:'new-write',role:'assistant',content:[{type:'toolCall',id:'write2',name:'write',argumentsText:JSON.stringify({path:'large.txt',content})}]},
		{id:'write-result',role:'toolResult',toolCallId:'write2',details:{diff,op:'create'},content:[]},
		{id:'raw-write',role:'assistant',content:[{type:'toolCall',id:'raw',name:'write',argumentsText:JSON.stringify({path:'raw.txt',content})}]},
		{id:'raw-result',role:'toolResult',toolCallId:'raw',content:[]},
		{id:'clipped',role:'assistant',content:[{type:'toolCall',id:'clipped',name:'edit',argumentsText:'{}'}]},
		{id:'clipped-result',role:'toolResult',toolCallId:'clipped',details:{path:'constructor',diff:'@@ -1,2 +1,2 @@\n-old\n+new'},content:[]});
	snapshot.state.rev++; socket.send(JSON.stringify(snapshot));
	await page.locator('.changes-file-head .chat-file-name',{hasText:'large.txt'}).waitFor();
	assert.equal(await page.locator('[data-change-file="large.txt"] .changes-line').count(),0);
	const large = page.locator('[data-change-file="large.txt"]');
	const scrollBeforeSearch = await page.locator('.changes-diffs').evaluate(el => el.scrollTop);
	await page.getByRole('button',{name:'在改动里搜索',exact:true}).click();
	const filter = page.getByRole('textbox',{name:'在改动里搜索',exact:true});
	await filter.fill('line 399');
	const hit = large.locator('.search-match');
	await hit.waitFor();
	assert.equal(await hit.count(), 1);
	assert(await hit.evaluate(el => {
		const view = el.closest('.changes-diffs').getBoundingClientRect();
		const rect = el.getBoundingClientRect();
		return rect.top >= view.top && rect.bottom <= view.bottom;
	}), 'search scrolls to hits in folded files');
	await filter.press('Escape');
	assert.equal(await large.locator('.changes-line').count(), 0, 'clearing search restores the original fold');
	assert(Math.abs((await page.locator('.changes-diffs').evaluate(el => el.scrollTop)) - scrollBeforeSearch) < 2);
	await large.locator('.changes-gap').click();
	assert.equal(await page.locator('[data-change-file="large.txt"] .changes-line').count(),401);
	assert.equal(await page.locator('.change-summary').count(),0, 'turn summary stays hidden while streaming; inline tool diffs remain available');
	const raw = page.locator('[data-change-file="raw.txt"]');
	await raw.locator('.changes-meta').waitFor();
	assert.equal(await raw.locator('.change-counts, .changes-line').count(), 0, 'input is not a diff');
	const clipped = page.locator('[data-change-file="constructor"]');
	await clipped.locator('.changes-meta', {hasText:'差异已截断'}).waitFor();
	assert.equal(await clipped.locator('.changes-line').count(), 2, 'a truncated patch still shows its visible lines');
	assert.equal(await clipped.locator('.change-counts').count(), 0);
	assert.equal(await page.locator('.changes-files > header .change-counts').count(), 0, 'incomplete file totals stay hidden');
	snapshot.state.isStreaming = false;
	snapshot.state.messages.push(
		{id:'second', role:'user', content:[{type:'text',text:'Rename an asset'}]},
		{id:'rename', role:'assistant', content:[{type:'toolCall',id:'move1',name:'edit',argumentsText:'{}'}]},
		{id:'moved', role:'toolResult', toolCallId:'move1', details:{perFileResults:[{path:'after.txt',sourcePath:'an-asset-before.txt',op:'move',diff:'-1 old\n+1 new'}]}, content:[]});
	snapshot.state.rev++; socket.send(JSON.stringify(snapshot));
	await page.locator('.change-summary[data-turn-id=second]').waitFor();
	assert.equal(await page.locator('.change-summary').count(), 2, 'one summary per edited reply, including grouped tool calls');
	await page.keyboard.press('Meta+d');
	await page.locator('.changes-panel').waitFor({state:'detached'});
	await page.setViewportSize({width:320,height:850});
	const addedFile = page.locator('.change-summary-file').filter({hasText:'large.txt'});
	await addedFile.waitFor();
	assert(await addedFile.evaluate(el => {
		const right = el.querySelector('.change-counts').getBoundingClientRect().right;
		return el.getBoundingClientRect().right - right < 14;
	}), 'created file counts stay aligned when the status label is hidden');
	await page.locator('.change-summary[data-turn-id=second] .change-review').click();
	await page.locator('[data-change-file="after.txt"]').waitFor();
	assert.match(await page.locator('.changes-file-head .chat-file-name').innerText(), /before\.txt.*after\.txt/s);
	assert(await page.locator('.changes-file-head').evaluate(el => {
		const name = el.querySelector('.chat-file-name').getBoundingClientRect();
		const arrow = el.querySelector('button > svg:last-child').getBoundingClientRect();
		return arrow.top < name.bottom && arrow.right <= el.getBoundingClientRect().right && el.scrollWidth <= el.clientWidth + 1;
	}), 'a rename, stats and chevron share one row on a 320px screen');
	await page.waitForFunction(() => document.activeElement?.closest('.changes-panel') !== null);
	await page.keyboard.press('ControlOrMeta+f');
	await page.locator('.changes-search input').fill('after');
	await page.keyboard.press('Escape');
	await page.locator('.changes-search').waitFor({state:'detached'});
	assert(await page.locator('.changes-panel').isVisible());
	await page.keyboard.press('Escape');
	await page.locator('.changes-panel').waitFor({state:'detached'});
	const opener = page.locator('.change-summary[data-turn-id=second] .change-review');
	assert(await opener.evaluate(el => el === document.activeElement), 'dismissed drawer restores focus to the Review button');
	await opener.click();
	await page.locator('.changes-panel').waitFor();
	await page.setViewportSize({width:1440,height:1000});
	assert.equal(await page.locator('.changes-turn select').inputValue(), 'second');
	await page.locator('.changes-turn select').selectOption('user');
	await page.locator('[data-change-file="app.ts"]').waitFor();
	assert.equal(await page.locator('[data-change-file="after.txt"]').count(), 0, 'history cannot mix turns');
	// Preferences are isolated per conversation and restored when returning.
	// The resumed seeded transcript makes this chat non-blank, so new_chat
	// opens a fresh conversation instead of reusing this one in place.
	const original = snapshot.state.conversationId;
	upstreamSocket.send(JSON.stringify({type:'new_chat'}));
	await page.waitForFunction(id => JSON.parse(sessionStorage.getItem(`pi-harness:changes:${id}`)).open, original);
	await page.locator('.changes-panel').waitFor({ state:'detached', timeout: 25000 });
	assert.notEqual(snapshot.state.conversationId, original);
	upstreamSocket.send(JSON.stringify({type:'switch_conversation',id:original}));
	await page.locator('.changes-panel').waitFor();
	assert.equal(snapshot.state.conversationId, original);
	// The changes toolbar shares the top row with Windows caption buttons.
	await page.addInitScript(() => { window.electronAPI = { platform:'win32', windowAction(){}, onWindowState(){return ()=>{};} }; });
	await page.reload(); await page.locator('.changes-panel').waitFor();
	const controls = await page.locator('.desktop-window-controls').boundingBox();
	assert.deepEqual(controls, { x: 13, y: 10, width: 72, height: 28 });
	const close = page.locator('.changes-toolbar > button').last();
	const closeBox = await close.boundingBox();
	assert(closeBox.y >= controls.y + controls.height || closeBox.x >= controls.x + controls.width, 'changes close button clears caption buttons');
	await close.click({trial:true});
	await page.screenshot({path:join(root, 'windows.png')});
	// Non-Git workspaces retain tool changes and hide Git scope controls.
	forceNotRepo = true; await page.reload(); await page.locator('.changes-panel').waitFor();
	await page.locator('.review-scope').waitFor({state:'detached'});
	assert.equal(await page.locator('.changes-file-head .chat-file-name',{hasText:'app.ts'}).count(),1);
	assert.deepEqual(errors,[]); console.log('35a changes panel browser checks passed');
} finally {
	await browser?.close();
	await stopFixtureServer(server);
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
