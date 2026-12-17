import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";
/** Classic v1.3.1 layout with the current document workbench. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from "./lib/test-env.mjs";
const port = 9286, root = mkdtempSync(join(tmpdir(), 'pi-classic-'));
const cwd = join(root, 'classic-workspace'); mkdirSync(cwd);
execFileSync('git', ['init', '-q'], { cwd });
writeFileSync(join(cwd, 'README.md'), '# Classic workspace\n\n用于阅读、编辑和分析的工作区。\n\n## A calmer workspace\n\nClassic body text and 中文正文。\n\n```js\nconst workspace = "classic";\n```\n');
let server, browser;
try {
	assert.equal(await portUp(port), false);
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_TOKEN: '', PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: join(root, 'data'), PI_WEB_OMP_HOME: join(root, 'agent') }, stdio: 'ignore' });
	for (let i = 0; i < 150 && !await portUp(port); i++) await new Promise(r => setTimeout(r, 100));
	assert(await portUp(port));
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(12000);
	const errors = [], external = [];
	let socket, baseState;
	await page.routeWebSocket('**/ws', route => {
		socket = route; const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => { const message = JSON.parse(wire.toString()); if (message.type === 'snapshot' || message.type === 'snapshot_delta') {
				message.state.omp = projectedOmp(message.state);
				if (message.type === 'snapshot') baseState = message.state;
			}
			route.send(JSON.stringify(message)); });
	});
	page.on('pageerror', e => errors.push(e.message));
	await page.route('**/*', route => { if (!route.request().url().startsWith(`http://127.0.0.1:${port}`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
	await page.goto(`http://127.0.0.1:${port}`);
	mkdirSync('tests/scratch', { recursive: true });
	await page.locator('.workspace-start-create').click();
	await page.locator('.workspace-name-field input').fill('Studio');
	await page.locator('.workspace-name-actions button').last().click();
	await page.locator('.project-welcome .workspace-start-create').click();
	await page.locator('.fpk-open-btn').click();
	await page.locator('.project-item.active').waitFor();
	assert(await page.locator('.inputbar textarea').isVisible());
	assert.equal(await page.locator('.home-onboarding, .conversation-home-heading, .workbench-panel-tabs').count(), 0);
	await page.evaluate(() => document.fonts.ready);
	const tokens = await page.evaluate(() => Object.fromEntries(['--bg','--accent','--r-sm','--r-md','--r-lg'].map(k => [k, getComputedStyle(document.documentElement).getPropertyValue(k).trim().toLowerCase()])));
	assert.deepEqual(tokens, {'--bg':'#ffffff','--accent':'#008ac4','--r-sm':'6px','--r-md':'8px','--r-lg':'12px'});
	assert(await page.locator('.statusbar').isVisible());
	assert.equal(Math.round((await page.locator('.statusbar').boundingBox()).height), 26);
	assert.deepEqual(await page.locator('.unified-nav [data-nav-id]').evaluateAll(items => items.map(el => el.dataset.navId)), ['chat','knowledge','plugins','skills','playground','notes','terminal','review','nodes','trace']);
	assert((await page.locator('body').evaluate(el => getComputedStyle(el).fontFamily)).includes('Inter'));
	assert.equal(await page.locator('.panel-left').evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px');
	assert.equal(Math.round((await page.locator('.drawer-left').boundingBox()).x), 0);
	assert(await page.locator('.panel-right .tree-root').isHidden());
	assert(await page.locator('.activity-panel').isHidden());
	assert.equal(await page.locator('.drawer-right .activity-panel, .workspace-splitter').count(), 0);
	await page.locator('.inputbar textarea').fill('Review this workspace');
	await page.screenshot({path:'tests/scratch/classic-chat.png'});
	await page.locator('.workspace-files-toggle').click();
	await page.locator('.file-name',{hasText:'README.md'}).first().click();
	await page.locator('.wiki-prose .fp-rich-document').waitFor();
	assert.equal(await page.locator('.wiki-document-heading h1').evaluate(el => getComputedStyle(el).fontFamily.split(',')[0].replaceAll('"','')), 'Inter');
	await page.screenshot({path:'tests/scratch/classic-wiki.png'});
	await page.keyboard.press('Escape');
	await page.locator('.wiki-document-dialog[open]').waitFor({ state: 'hidden' });
	await page.locator('.workspace-files-toggle').click();
	await page.locator('.topbar-more .chip').click();
	await page.locator('.dd-menu').getByRole('button',{name:'所有设置',exact:true}).click();
	await page.locator('.settings-modal').waitFor();
	await page.waitForFunction(() => getComputedStyle(document.querySelector('.settings-modal')).opacity === '1');
	await page.screenshot({path:'tests/scratch/classic-settings.png'});
	await page.keyboard.press('Escape');
	await page.evaluate(() => document.documentElement.dataset.appearance = 'dark');
	await page.waitForTimeout(250);
	await page.screenshot({path:'tests/scratch/classic-dark.png'});
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	await page.setViewportSize({width:390,height:844});
	await page.emulateMedia({reducedMotion:'reduce'});
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await page.screenshot({path:'tests/scratch/classic-mobile.png'});
	await page.locator('.topbar .brand .panel-toggle').click();
	await page.locator('.drawer-left.open .panel-left').waitFor();
	await page.screenshot({path:'tests/scratch/classic-mobile-sidebar.png'});
	await page.setViewportSize({width:1440,height:1000});
	const processMessages = [
		{id:'home-user',role:'user',content:[{type:'text',text:'Review the workspace'}]},
		{id:'home-read',role:'assistant',content:[{type:'text',text:'Inspecting the project.'},{type:'toolCall',id:'home-read-call',name:'read',argumentsText:JSON.stringify({path:'README.md'})}]},
		{id:'home-read-result',role:'toolResult',toolCallId:'home-read-call',toolName:'read',content:[{type:'text',text:'Project overview'}]},
		{id:'home-bash',role:'assistant',content:[{type:'toolCall',id:'home-bash-call',name:'bash',argumentsText:JSON.stringify({command:'pwd'})}]},
		{id:'home-bash-result',role:'toolResult',toolCallId:'home-bash-call',toolName:'bash',content:[{type:'text',text:cwd}]},
		{id:'home-answer',role:'assistant',content:[{type:'text',text:'The workspace is ready for review.'}]},
	];
	socket.send(JSON.stringify({type:'snapshot',state:{...baseState,isStreaming:false,streamingMessage:null,messages:processMessages,omp: projectedOmp(baseState, { todos: [
		{ phase: 'Review', text: 'Read the project', status: 'completed' }, { phase: 'Review', text: 'Review the workspace', status: 'completed' },
	] })}}));
	await page.getByText('The workspace is ready for review.',{exact:true}).waitFor();
	await page.getByText('Inspecting the project.',{exact:true}).first().waitFor();
	assert.equal(await page.locator('.execution-summary').innerText(), 'Explored files, ran commands');
	assert.equal(await page.locator('.execution-progress').innerText(), '2/2 steps');
	await page.screenshot({path:'tests/scratch/classic-conversation.png'});
	await openTaskPanel(page, 'zh');
	await page.locator('.activity-panel .omp-todo-list li[data-step=completed]').filter({ hasText: 'Review the workspace' }).waitFor();
	assert(await page.locator('.right-files-pane [role=tree]').isHidden(), 'Tasks replaces Files');
	await page.locator('.workspace-files-toggle').click();
	await page.locator('.tree-root').waitFor();
	assert.equal(await page.locator('.inputbar textarea').inputValue(),'Review this workspace');
	socket.send(JSON.stringify({type:'snapshot',state:{...baseState,isStreaming:true,streamingMessage:null,messages:[{id:'classic-wait',role:'user',content:[{type:'text',text:'Analyze this workspace'}]}]}}));
	await page.locator('.waiting-indicator').waitFor();
	assert.equal(await page.locator('.waiting-brand').count(), 0);
	assert.deepEqual(errors, []); assert.deepEqual(external, []);
	console.log('PASS classic UI: tokens, optional panels, footer, flat transcript, same-chat Wiki, settings, dark and mobile');
} finally {
	await browser?.close();
	if (server) { server.kill('SIGTERM'); if (server.exitCode === null) await new Promise(r => server.once('exit',r)); }
	rmSync(root,{recursive:true,force:true});
}
