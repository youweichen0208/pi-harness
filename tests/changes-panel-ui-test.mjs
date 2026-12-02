/** 35a: real browser + isolated Git repository, deterministic SDK transcript. */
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
// Seeded transcript with a real user turn. Ordinary attach resumes the most
// recent session, so the server starts on this non-blank chat: the fixture
// messages are injected into snapshots only, and without real work new_chat
// would reuse the blank chat in place instead of opening a fresh one.
const sessionsDir = join(root, 'agent', 'sessions', `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`);
mkdirSync(sessionsDir, { recursive: true });
const seededSession = join(sessionsDir, '2026-10-19T00-00-00-000Z_seed.jsonl');
writeFileSync(seededSession, [
	{ type: 'session', version: 3, id: 'seed', timestamp: '2026-10-19T00:00:00.000Z', cwd },
	{ type: 'user', id: 'user-seed', parentId: null, timestamp: '2026-10-19T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'SEEDED_TURN' }], timestamp: Date.now() } },
].map(row => JSON.stringify(row)).join('\n') + '\n');
const messages = [
	{ id:'user', role:'user', content:[{type:'text',text:'Update the application'}] },
	{ id:'intro', role:'assistant', content:[{type:'text',text:'先检查应用配置。'}] },
	{ id:'cmd', role:'assistant', content:[{type:'toolCall',id:'bash1',name:'bash',argumentsText:JSON.stringify({command:'git status --short'})}] },
	{ id:'cmd-result', role:'toolResult',toolCallId:'bash1',content:[{type:'text',text:'app.ts'}] },
	{ id:'edit',role:'assistant',content:[{type:'toolCall',id:'edit1',name:'edit',argumentsText:JSON.stringify({path:'app.ts',oldText:'const value5 = "old";',newText:'const value5 = "new";'})}] },
	{ id:'edit-result',role:'toolResult',toolCallId:'edit1',details:{diff:'-6 const value5 = "old";\n+6 const value5 = "new";',firstChangedLine:6},content:[] },
	{ id:'answer',role:'assistant',timestamp:Date.now(),content:[{type:'text',text:'Updated the configuration in app.ts.'}] },
];
let server, browser, snapshot, socket, upstreamSocket, forceNotRepo = false, regenerated, logWire = false;
try {
	// Give the real session the same user turn so new_chat opens a second conversation.
	process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
	const { SessionManager } = await import('@earendil-works/pi-coding-agent');
	SessionManager.create(cwd).appendMessage({ role: 'user', content: messages[0].content, timestamp: Date.now() });
	server = spawn(process.execPath,['dist/server/index.js'],{env:{...testEnv(),PORT:String(port),PI_WEB_CWD:cwd,PI_WEB_DATA_DIR:join(root,'data')},stdio:['ignore','pipe','pipe']});
	let log=''; server.stdout.on('data', data=>log+=data); server.stderr.on('data',data=>log+=data);
	for(let n=0;n<100&&!await portUp(port);n++) await sleep(100); assert(await portUp(port),log);
	browser=await chromium.launch({executablePath:CHROME_PATH});
	const page=await browser.newPage({viewport:{width:1440,height:1000}}); page.setDefaultTimeout(10000);
	const errors=[]; page.on('pageerror',error=>errors.push(error.message));
	await page.routeWebSocket('**/ws',route=>{
		socket = route; const upstream=route.connectToServer(); upstreamSocket = upstream; route.onMessage(wire=>{ const message = JSON.parse(String(wire)); if (message.type === 'edit_message') { regenerated = message; return; } upstream.send(wire); });
		upstream.onMessage(wire=>{
			const msg=JSON.parse(String(wire));
			if(msg.type==='snapshot') Object.assign(msg.state,{messages,piConfigured:true,isStreaming:false,taskProgress:{id:'task',conversationId:msg.state.conversationId,sourceMessageId:'user',title:'Update',status:'done',startedAt:1,completed:1,steps:[{id:'step',messageId:'edit',title:'Edit',status:'done',startedAt:1,artifacts:[{toolCallId:'edit1',kind:'edit',path:'app.ts',label:'app.ts'}]}]}});
			if (msg.type === 'snapshot') snapshot = structuredClone(msg);
			if (forceNotRepo && msg.type === 'scm_data' && msg.kind === 'status') Object.assign(msg, { notRepo: true, files: [], branches: [] });
			if (logWire) console.log('WIRE', msg.type, msg.type==='snapshot' ? JSON.stringify({msgs: msg.state.messages.length, streaming: msg.state.isStreaming, conv: msg.state.conversationId, rev: msg.state.rev, file: msg.state.sessionFile}) : msg.type==='snapshot_delta' ? JSON.stringify({conv: msg.conversationId, baseRev: msg.baseRev}) : '');
			if(msg.type!=='snapshot_delta') route.send(JSON.stringify(msg));
		});
	});
	await page.goto(`http://localhost:${port}`);
	await page.locator('.change-summary:not(.change-summary-inline)').waitFor();
	assert.equal(await page.locator('.change-summary:not(.change-summary-inline)').count() > 0, true);
	// Settled edits retain an inline diff; the turn summary opens the separate panel.
	assert.equal(await page.locator('.change-card.done').count(), 1, 'a settled edit stays visible');
	assert.equal(await page.locator('.change-card.done .change-card-body').count(), 1, 'a settled edit shows its diff');
	assert.equal(await page.locator('.bash-group.historical-step').count(),1);
	assert.equal(await page.locator('.bash-group-head').count(), 0);
	const singleHead = page.locator('.process-group.single-command > .process-group-head.single-head');
	// 单条命令默认收起（2026-11）：展开后才出现组头与命令行。
	assert.equal(await page.locator('.process-group.single-command > .process-group-rows').evaluate(el => el.hidden), true, 'a settled single command starts collapsed');
	await page.locator('.process-group.single-command > .process-group-head').click();
	await singleHead.waitFor();
	assert.equal(await singleHead.count(), 1, 'a single successful command keeps a quiet label row');
	assert.equal(await singleHead.locator('.process-group-chevron').count(), 1, 'single and multi-command headers share the same toggle');
	assert.equal(await singleHead.getAttribute('aria-expanded'), 'true');
	assert.equal(await page.locator('.command-turn-summary').count(), 0);
	await page.locator('.bash-row').waitFor({state:'visible'});
	assert.match(await page.locator('.bash-row').textContent(), /git status/);
	// Reference redesign: both appearances and compact layouts keep real content reachable.
	mkdirSync('tests/scratch', { recursive: true });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	for (const appearance of ['light', 'dark']) {
		await page.evaluate(value => document.documentElement.dataset.appearance = value, appearance);
		for (const width of [1440, 1000, 390]) {
			await page.setViewportSize({ width, height: 1000 });
			assert(await page.locator('.change-summary:not(.change-summary-inline) .change-summary-file').isVisible());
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
	await page.locator('.change-summary:not(.change-summary-inline) .change-summary-file').click();
	await page.locator('.changes-panel .changes-line.add .hljs-string', { hasText: 'new' }).first().waitFor();
	assert.equal(await page.locator('.changes-panel .changes-line mark').count(), 0, 'issue #181 uses full-line syntax color without word-level marks');
	assert.match(await page.locator('.changes-panel .changes-line.add code').first().textContent(), /const value5 = "new";/);
	assert.equal(await page.locator('.change-summary:not(.change-summary-inline) .change-summary-file.selected').count(),1);
	await page.locator('.app.left-collapsed').waitFor();
	let box=await page.locator('.changes-panel').boundingBox(); assert.equal(box.x,656); assert.equal(box.width,784);
	await page.locator('.changes-panel').getByRole('button',{name:'文件列表',exact:true}).click();
	assert.equal(await page.locator('.changes-files .selected').count(),1);
	await page.getByRole('button',{name:'整个分支',exact:true}).click();
	await page.locator('.changes-panel .changes-gap').first().waitFor();
	assert.equal(await page.locator('.changes-panel .changes-line.add').count(),2);
	await page.locator('.changes-panel .changes-gap').first().click();
	assert((await page.locator('.changes-panel .changes-line.context').count())>10);
	while (await page.locator('.changes-panel .changes-gap').count()) await page.locator('.changes-panel .changes-gap').first().click();
	await page.locator('.changes-diffs').evaluate(el=>el.scrollTop=0);
	await page.locator('.changes-panel').focus(); await page.keyboard.press('j'); await page.keyboard.press('j');
	const afterNext = await page.locator('.changes-diffs').evaluate(el=>el.scrollTop); assert(afterNext > 0);
	await page.keyboard.press('k'); assert((await page.locator('.changes-diffs').evaluate(el=>el.scrollTop)) < afterNext);
	await page.getByRole('button',{name:'未提交',exact:true}).click();
	await page.locator('.changes-file-head code',{hasText:'untracked.txt'}).waitFor();
	await page.getByRole('button',{name:'在改动里搜索',exact:true}).click();
	await page.getByRole('textbox',{name:'在改动里搜索',exact:true}).fill('missing-query');
	assert.equal(await page.locator('.changes-file').count(),0);
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	assert(await page.locator('.inputbox textarea').evaluate(el => el === document.activeElement));
	await page.getByRole('button',{name:'本轮',exact:true}).click();
	await page.locator('.changes-panel .changes-line.add .hljs-string', { hasText: 'new' }).first().waitFor();
	assert.equal(await page.locator('.changes-panel .changes-line mark').count(), 0, 'issue #181 uses full-line syntax color without word-level marks');
	assert.match(await page.locator('.changes-panel .changes-line.add code').first().textContent(), /const value5 = "new";/);
	await page.screenshot({path:'/tmp/pi-changes-35a-wide.png'});
	await page.setViewportSize({width:1100,height:850});
	box=await page.locator('.changes-panel').boundingBox(); assert.equal(box.width,720); assert.equal(box.x,380);
	await page.screenshot({path:'/tmp/pi-changes-35a-drawer.png'});
	await page.setViewportSize({width:1440,height:1000});
	await page.keyboard.press('Meta+d'); await page.locator('.changes-panel').waitFor({state:'detached'});
	await page.locator('.app.left-collapsed').waitFor({state:'detached'});
	await page.keyboard.press('Meta+d'); await page.locator('.changes-panel').waitFor();
	await page.evaluate(()=>document.documentElement.dataset.appearance='dark');
	await page.screenshot({path:'/tmp/pi-changes-35a-dark.png'});
	// Desktop reply actions are a hover-revealed floating chip; hover the owning message
	// (as a user does) before clicking, otherwise the hidden chip cannot be hit-tested.
	const regenerate = page.locator('.reply-actions').filter({has: page.getByRole('button',{name:'重新生成',exact:true})});
	await regenerate.locator('xpath=preceding-sibling::div[1]').hover();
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
	snapshot.state.messages.push({id:'new-write',role:'assistant',content:[{type:'toolCall',id:'write2',name:'write',argumentsText:JSON.stringify({path:'large.txt',content})}]},{id:'write-result',role:'toolResult',toolCallId:'write2',content:[]});
	snapshot.state.taskProgress.steps[0].artifacts.push({toolCallId:'write2',kind:'write',path:'large.txt',label:'large.txt'});
	snapshot.state.rev++; socket.send(JSON.stringify(snapshot));
	await page.locator('.changes-file-head code',{hasText:'large.txt'}).waitFor();
	assert.equal(await page.locator('[data-change-file="large.txt"] .changes-line').count(),0);
	await page.locator('[data-change-file="large.txt"] .changes-gap').click();
	assert.equal(await page.locator('[data-change-file="large.txt"] .changes-line').count(),401);
	assert.equal(await page.locator('.change-summary:not(.change-summary-inline)').count(),0, 'turn summary stays hidden while streaming; inline tool diffs remain available');
	// Preferences are isolated per conversation and restored when returning.
	// The resumed seeded transcript makes this chat non-blank, so new_chat
	// opens a fresh conversation instead of reusing this one in place.
	const original = snapshot.state.conversationId;
	upstreamSocket.send(JSON.stringify({type:'new_chat'}));
	await sleep(1500);
	console.log('DEBUG3', JSON.stringify({nodeConv: snapshot.state.conversationId, original, panel: await page.locator('.changes-panel').count(), keys: await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('pi-harness:changes:')))}));
	await page.waitForFunction(id => JSON.parse(sessionStorage.getItem(`pi-harness:changes:${id}`)).open, original);
	await page.locator('.changes-panel').waitFor({state:'detached'});
	assert.notEqual(snapshot.state.conversationId, original);
	upstreamSocket.send(JSON.stringify({type:'switch_conversation',id:original}));
	await page.locator('.changes-panel').waitFor();
	assert.equal(snapshot.state.conversationId, original);
	// The changes toolbar shares the top row with Windows caption buttons.
	await page.addInitScript(() => { window.electronAPI = { platform:'win32', windowAction(){}, onWindowState(){return ()=>{};} }; });
	await page.reload(); await page.locator('.changes-panel').waitFor();
	const controls = await page.locator('.desktop-window-controls').boundingBox();
	assert.equal(Math.round(controls.x + controls.width), page.viewportSize().width);
	const close = page.locator('.changes-toolbar > button').last();
	const closeBox = await close.boundingBox();
	assert(closeBox.x + closeBox.width <= controls.x, 'changes close button clears caption buttons');
	await close.click({trial:true});
	await page.screenshot({path:'/tmp/pi-changes-35a-windows.png'});
	// Non-Git workspaces retain tool changes and hide Git scope controls.
	forceNotRepo = true; await page.reload(); await page.locator('.changes-panel').waitFor();
	await page.locator('.changes-scopes').waitFor({state:'detached'});
	assert.equal(await page.locator('.changes-file-head code',{hasText:'app.ts'}).count(),1);
	assert.deepEqual(errors,[]); console.log('35a changes panel browser checks passed');
} finally {
	await browser?.close(); server?.kill('SIGTERM');
	if(server) await new Promise(resolve=>{server.once('exit',resolve);setTimeout(resolve,4000).unref();});
	rmSync(root,{recursive:true,force:true});
}
