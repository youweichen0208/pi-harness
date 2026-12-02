import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { listenIsolated } from './lib/isolated-server.mjs';
const root=mkdtempSync(join(tmpdir(),'pi-session-menu-'));let browser,server;
try {
	await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
	import React from 'react';import {createRoot} from 'react-dom/client';import {LeftPanel} from './web/src/components/LeftPanel';import {LanguageProvider} from './web/src/i18n';
	window.sent=[];const noop=()=>{};
	createRoot(document.getElementById('root')).render(<LanguageProvider><div className="design-workspace"><LeftPanel directoryCollapsed={false} onToggleDirectory={noop} onNavigate={noop} onOpenSettings={noop} onNewChat={noop} ready status="open" cwd="/project" sessionFile="/session" activeConversationId="a" conversations={[]} sessions={[{path:'/session',name:'Example session',modified:Date.now(),messageCount:2}]} projects={[{path:'/project',firstAdded:1,lastUsed:1}]} projectWorkspaces={{revision:1,workspaces:[{id:'w',name:'Work',paths:['/project']}]}} send={m=>{window.sent.push(m);return true;}} active={false}/></div></LanguageProvider>);
	`},outfile:join(root,'test.js'),bundle:true,platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'});
	server=createServer((req,res)=>{const css=req.url==='/styles.css',js=req.url==='/test.js';res.setHeader('content-type',css?'text/css':js?'text/javascript':'text/html');res.end(css?readFileSync('web/src/styles.css'):js?readFileSync(join(root,'test.js')):'<meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><div id="root"></div><script src="/test.js"></script>');});
	const port=await listenIsolated(server);browser=await chromium.launch({executablePath:CHROME_PATH});const page=await browser.newPage({viewport:{width:800,height:600}});await page.goto(`http://127.0.0.1:${port}`);
	const row=page.locator('.session-item');await row.waitFor();assert.equal(await page.locator('.session-item + .lp-menu-zone .lp-menu-trigger').count(),0);
	await row.click({button:'right'});await page.locator('.session-action-menu').waitFor();assert.equal(await page.evaluate(()=>window.sent.some(m=>m.type==='switch_session'||m.type==='switch_conversation')),false);
	assert(await page.locator('.session-action-menu').evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;}));
	await page.keyboard.press('Escape');await page.locator('.session-action-menu').waitFor({state:'detached'});assert(await row.evaluate(e=>e===document.activeElement));
	await page.keyboard.press('Shift+F10');await page.locator('.session-action-menu').waitFor();await page.keyboard.press('ArrowDown');assert(await page.locator('.session-action-menu button').nth(1).evaluate(e=>e===document.activeElement));
	await page.mouse.click(700,500);await page.locator('.session-action-menu').waitFor({state:'detached'});
	const project=page.locator('.project-item');assert.equal(await page.locator('.project-item + .lp-menu-zone .lp-menu-trigger').count(),0);
	await project.click({button:'right'});await page.locator('.workspace-project-menu').waitFor();assert.equal(await row.count(),1);assert.equal(await page.locator('.workspace-project-menu [role="menuitem"]').count(),3);
	await page.keyboard.press('Escape');await page.locator('.workspace-project-menu').waitFor({state:'detached'});assert(await project.evaluate(e=>e===document.activeElement));
	await page.keyboard.press('Shift+F10');await page.locator('.workspace-project-menu').waitFor();await page.keyboard.press('Escape');
	console.log('PASS project/session context menus, no dots, no navigation, keyboard and dismissal');
} finally {await browser?.close();if(server)await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});}
