/** Real EditWriteCard state transitions must keep the shared diff appearance. */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { listenIsolated } from './lib/isolated-server.mjs';
const root = mkdtempSync(join(tmpdir(), 'pi-write-style-'));
let browser, server;
try {
	await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
		import React from 'react'; import {createRoot} from 'react-dom/client';
		import {EditWriteCard} from './web/src/components/EditWriteCard'; import {LanguageProvider} from './web/src/i18n';
		const root=createRoot(document.getElementById('root'));
		window.renderState=(state,tool='write')=>{const content=Array.from({length:30},(_,i)=>'const value'+i+' = "hello";').join('\\n');
		const block={type:'toolCall',id:'fixture',name:tool,argumentsText:JSON.stringify(tool==='write'?{path:'sample.ts',content}:{path:'sample.ts',oldText:'const old = 1;',newText:content})};
		root.render(<LanguageProvider><div className="design-workspace"><div className="msg"><div className="msg-body"><EditWriteCard live item={{block,view:{streaming:state==='running',...(state==='running'?{status:{toolCallId:'fixture',toolName:tool,running:true}}:{result:{id:'result',role:'toolResult',toolCallId:'fixture',isError:state==='error',content:[{type:'text',text:state==='error'?'Write failed':'Successfully wrote file'}]}})}}}/></div></div></div></LanguageProvider>);};window.renderState('running');
	` }, outfile: join(root, 'test.js'), bundle: true, platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
	server=createServer((req,res)=>{const css=req.url==='/styles.css',js=req.url==='/test.js';res.setHeader('content-type',css?'text/css':js?'text/javascript':'text/html');res.end(css?readFileSync('web/src/styles.css'):js?readFileSync(join(root,'test.js')):'<meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><div id="root"></div><script src="/test.js"></script>');});
	const port=await listenIsolated(server); browser=await chromium.launch({executablePath:CHROME_PATH});const page=await browser.newPage({viewport:{width:1100,height:800},reducedMotion:'reduce'});
	await page.goto(`http://127.0.0.1:${port}`);
	const appearance=(kind='add')=>page.locator(`.change-line.${kind}, .changes-line.${kind}`).first().evaluate(el=>({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el.querySelector('code')).color,font:getComputedStyle(el).fontSize}));
	const readToolColors = () => page.locator('.change-card').evaluate(card => {
		return ['.change-verb', '.change-state', '.change-live-status .thinking-label'].map(selector => {
			const element = card.querySelector(selector);
			return element && getComputedStyle(element).color;
		});
	});
	for(const theme of ['light','dark']) for(const tool of ['write','edit']) {
		await page.evaluate(theme=>document.documentElement.dataset.appearance=theme,theme);
		await page.evaluate(tool=>window.renderState('done',tool),tool);await page.locator('.change-card.done').waitFor();const completed=await appearance();assert.equal(await page.locator(".change-live-status").count(),0);
		for(const state of ['running','error']) {
			await page.evaluate(({state,tool})=>window.renderState(state,tool),{state,tool});await page.locator(`.change-card.${state==='error'?'err':state}`).waitFor();
			assert.equal(await page.locator('.change-live-status').count(),state==='running'?1:0);
			await page.evaluate(() => { document.documentElement.dataset.bubbleColor = 'lavender'; });
			const colors = await readToolColors();
			await page.evaluate(() => { document.documentElement.dataset.bubbleColor = 'mint'; });
			assert.deepEqual(await readToolColors(), colors);
			if(state==='running') assert.equal(await page.locator('.change-live-status').textContent(),tool==='edit'?'Editing':'Writing');
			const originalOnly=state==='error'&&tool==='edit';const actual=await appearance(originalOnly?'context':'add');await page.screenshot({path:join(tmpdir(),`pi-${tool}-${state}-${theme}.png`)});
			if(originalOnly) { assert.equal(actual.font,completed.font); assert.equal(actual.color,completed.color); assert.notEqual(actual.background,completed.background); }
			else assert.deepEqual(actual,completed,`${tool}/${state}/${theme}: diff appearance must match completion`);
			if(originalOnly) { assert.equal(await page.locator('.change-line, .changes-line').count(),1); continue; }
			assert.equal(await page.locator('.change-line, .changes-line').count(),12);
			await page.locator('.change-more').click();assert.equal(await page.locator('.change-line.add, .changes-line.add').count(),30);await page.locator('.change-more').click();
		}
	}
	await page.evaluate(()=>window.renderState('running','write'));
	await page.locator('.change-card.running').waitFor();
	await page.setViewportSize({width:375,height:812});
	assert(await page.locator('.change-card').evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1));
	await page.screenshot({path:join(tmpdir(),'pi-write-state-mobile.png')});
	await page.setViewportSize({width:812,height:375});
	assert(await page.locator('.change-card').evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1));
	console.log('PASS write/edit running, completion and failure share light/dark diff styling and expansion');
} finally { await browser?.close(); if(server) await new Promise(resolve=>server.close(resolve));rmSync(root,{recursive:true,force:true}); }
