import { profileEnv } from "./lib/pi-profile.mjs";
import assert from 'node:assert/strict';
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {CHROME_PATH} from './lib/chrome.mjs';
import { contrastRatios } from "./lib/contrast.mjs";
const root=mkdtempSync(join(tmpdir(),'pi-fluid-'));
const cwd=join(root,'pi-harness');mkdirSync(cwd);writeFileSync(join(cwd,'README.md'),'# Project\n');
let server,browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(join(root, "data")) } });
	const port = server.port;
	browser=await chromium.launch({executablePath:CHROME_PATH});
	mkdirSync('tests/scratch',{recursive:true});
	const page=await browser.newPage({viewport:{width:1440,height:960},hasTouch:true});
	const errors=[];page.on('pageerror',e=>errors.push(String(e)));
	await page.goto(`http://localhost:${port}`);
	page.setDefaultTimeout(9000);
	await page.getByRole('button',{name:'新建 Workspace',exact:true}).first().click();
	const workspaceDialog=page.getByRole('dialog',{name:'新建 Workspace',exact:true});
	await workspaceDialog.getByRole('textbox').fill('Engineering');
	await workspaceDialog.getByRole('button',{name:'创建 Workspace',exact:true}).click();
	await page.locator('.project-welcome .workspace-start-create').click();
	await page.locator('.fpk-modal-foot input').fill(cwd);
	await page.locator('.fpk-open-btn').click();
	await page.locator('.fpk-modal').waitFor({state:'detached'});
	await page.locator('.project-item.active').waitFor();
	assert((await page.locator('.project-item.active').boundingBox()).height >= 44, 'touch project row');
	await page.locator('.compact-workspace-trigger').click();
	for(const theme of ['warm','mist','sage','oat','graphite']) {
		await page.evaluate(value=>{document.documentElement.dataset.theme=value;document.documentElement.dataset.appearance=value==='graphite'?'dark':'light';},theme);
		const results=await contrastRatios(page,'.workspace-picker input','::placeholder');
		assert.equal(results.length,1);
		assert(results[0].ratio>=4.5,`${theme} search placeholder: ${JSON.stringify(results[0])}`);
	}
	await page.keyboard.press('Escape');
	await page.evaluate(()=>{document.documentElement.dataset.theme='warm';document.documentElement.dataset.appearance='light';});
	const resize=page.locator('.resize-left');
	const before=await page.locator('.panel-left').evaluate(el=>el.getBoundingClientRect().width);
	await resize.focus(); await page.keyboard.press('ArrowRight');
	assert.equal(Math.round(await page.locator('.panel-left').evaluate(el=>el.getBoundingClientRect().width)),Math.round(before+16));
	await page.locator('.inputbox textarea').focus();
	await page.screenshot({path:'tests/scratch/fluid-web-light.png'});
	await page.evaluate(()=>document.documentElement.dataset.appearance='dark');
	await sleep(300);
	await page.screenshot({path:'tests/scratch/fluid-web-dark.png'});
	await page.evaluate(()=>document.documentElement.dataset.appearance='light');
	await page.setViewportSize({width:390,height:844});
	assert(await page.evaluate(()=>matchMedia('(pointer: coarse)').matches));
	await page.waitForFunction(()=>document.querySelector('.drawer-left').inert);

	for(const button of await page.locator('.topbar button:visible').all()) {
		const box=await button.boundingBox();assert(box.width>=44&&box.height>=44,`touch target too small: ${await button.evaluate(el=>el.title||el.textContent)} ${JSON.stringify(box)}`);
	}
	assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
	const toggle=page.locator('.topbar .brand .panel-toggle');
	const drawer=page.locator('.drawer-left');
	await page.waitForFunction(()=>document.querySelector(".drawer-left").inert);
	await toggle.click();
	await page.waitForFunction(()=>Math.abs(document.querySelector('.drawer-left').getBoundingClientRect().x)<1);
	assert.equal(await drawer.evaluate(el=>el.inert),false);
	for(const button of [drawer.locator('.fluid-drawer-close'),drawer.locator('.compact-workspace-trigger')]) {
		const box=await button.boundingBox();assert(box.width>=44&&box.height>=44,JSON.stringify(box));
	}
	assert(await drawer.locator('.fluid-drawer-close').evaluate(el=>el===document.activeElement));
	// A real pointer drag follows the pointer, then release momentum dismisses.
	const grip=await drawer.locator('.fluid-drawer-grip').boundingBox();
	// Send real Chromium input with an explicit 85ms gesture. The bounding
	// box round trip may take over 100ms on a busy runner and must not
	// turn a flick into a stationary release.
	const input=await page.context().newCDPSession(page);
	const start=Date.now()/1000-0.2;
	const pointer=(type,offset,ms)=>input.send("Input.dispatchMouseEvent",{
		type,x:grip.x+offset,y:grip.y+20,button:"left",buttons:type==="mouseReleased"?0:1,
		clickCount:type==="mouseMoved"?0:1,timestamp:start+ms/1000,
	});
	await pointer("mousePressed",160,0);
	for(let step=1;step<=5;step++) await pointer("mouseMoved",160-step*17,step*16);
	const dragged=await drawer.boundingBox();assert(dragged.x < -60 && dragged.x > -100);
	await pointer("mouseReleased",75,85);
	await input.detach();
	await page.waitForFunction(()=>document.querySelector('.drawer-left').inert);
	await toggle.click();
	await page.waitForFunction(()=>Math.abs(document.querySelector('.drawer-left').getBoundingClientRect().x)<1);
	await page.mouse.move(grip.x+160,grip.y+20);await page.mouse.down();
	await page.mouse.move(grip.x+100,grip.y+20,{steps:3});
	await drawer.locator('.fluid-drawer-grip').dispatchEvent('pointercancel',{pointerId:1});
	await page.mouse.up();
	await page.waitForFunction(()=>Math.abs(document.querySelector('.drawer-left').getBoundingClientRect().x)<1);
	await page.screenshot({path:'tests/scratch/fluid-mobile.png'});
	await page.keyboard.press('Escape');
	await page.waitForFunction(()=>document.querySelector('.drawer-left').inert);
	assert(await toggle.evaluate(el=>el===document.activeElement));
	// Interrupt a closing spring with an immediate reopen, without waiting for transitionend.
	await toggle.click(); await sleep(70);
	await drawer.locator('.fluid-drawer-close').evaluate(el=>el.click());
	await sleep(30);
	const closingX=await drawer.evaluate(el=>el.getBoundingClientRect().x);
	await toggle.evaluate(el=>el.click());
	const reopenedX=await drawer.evaluate(el=>el.getBoundingClientRect().x);
	assert(Math.abs(reopenedX-closingX)<65, 'reopening does not snap to the closed endpoint');
	await page.waitForFunction(()=>Math.abs(document.querySelector('.drawer-left').getBoundingClientRect().x)<1);
	await page.emulateMedia({reducedMotion:'reduce'});
	await drawer.locator('.fluid-drawer-close').click();
	assert(await drawer.evaluate(el=>el.inert));
	await toggle.click();
	assert(Math.abs((await drawer.boundingBox()).x)<1);
	await page.emulateMedia({contrast:'more'});
	assert.equal(await drawer.evaluate(el=>getComputedStyle(el).backdropFilter),'none');
	await drawer.locator('.fluid-drawer-close').click();
	await page.waitForFunction(()=>document.querySelector('.drawer-left').inert);
	await page.locator('.workspace-files-toggle').click();
	const files=page.locator('.drawer-right.open');
	await files.waitFor();
	assert(await files.locator('.fluid-drawer-grip > span:first-child').isVisible());
	assert.equal(await files.locator('.panel-title > span:first-child').isVisible(),false);
	assert(await files.locator('.panel-title .tree-menu-trigger').first().isVisible());
	for (const selector of ['.tree-search', '.tree-root', '[data-tree-node="README.md"]', '.file-attach.inline']) {
		const target = files.locator(selector).first();
		await target.waitFor();
		const box = await target.boundingBox();
		assert(box.height >= 44 && box.width >= 44, 'touch file target ' + selector);
	}
	const closeBox=await files.locator('.fluid-drawer-close').boundingBox();assert(closeBox.width>=44&&closeBox.height>=44);
	await files.locator('.fluid-drawer-close').click();
	await page.waitForFunction(()=>document.querySelector('.drawer-right').inert);
	assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
	assert.deepEqual(errors,[]);
	await page.close();
	// Desktop shell geometry: titlebar controls stay outside the navigation hit area.
	for(const platform of ['darwin','win32']) {
		const desktop=await browser.newPage({viewport:{width:1100,height:850}});
		await desktop.addInitScript(platform=>{window.electronAPI={platform,windowAction(){},onWindowState(){return()=>{};}};},platform);
		await desktop.goto(`http://localhost:${port}`);
		await desktop.locator('.topbar').waitFor();
		const controls=desktop.locator('.desktop-window-controls');
		if(platform==='win32') {
			const c=await controls.boundingBox(), a=await desktop.locator('.topbar-actions').boundingBox();
			assert.deepEqual(c,{x:13,y:10,width:72,height:28});
			assert(a.x>=c.x+c.width,'header clears caption buttons');
		}
		await desktop.screenshot({path:`tests/scratch/fluid-desktop-${platform}.png`});
		await desktop.close();
	}
	console.log('PASS fluid interface: Web light/dark, keyboard resize, pointer tracking, momentum, interruption, focus restoration, reduced motion, contrast and desktop shells');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
