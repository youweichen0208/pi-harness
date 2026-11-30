/** Real CodemodeCard rendered read-only; browser decoding and mutation controls. */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";
const root = mkdtempSync(join(tmpdir(), "pi-image-preview-"));
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGOYUHDgPwgzwBgAX7QK/QPmt8EAAAAASUVORK5CYII=';
let browser, server;
try {
	await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {CodemodeCard} from './web/src/components/CodemodeCard'; import {LanguageProvider} from './web/src/i18n'; const content=[{type:'image',dataUrl:'data:image/png;base64,${png}'},{type:'image',dataUrl:'data:image/png;base64,broken'},{type:'image'}]; const root=createRoot(document.getElementById('root')); const render=()=>root.render(<LanguageProvider><CodemodeCard readOnly block={{type:'toolCall',id:'preview',name:'codemode',argumentsText:'{}'}} view={{streaming:false,result:{id:'result',role:'toolResult',content,timestamp:1}}}/></LanguageProvider>); render(); window.repairPreview=()=>{content[1]={type:'image',dataUrl:content[0].dataUrl};render();};` }, outfile: join(root, 'test.js'), bundle: true, platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
	server = createServer((req, res) => { res.setHeader('content-type', req.url === '/test.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8'); res.end(req.url === '/test.js' ? readFileSync(join(root, 'test.js')) : '<meta charset="utf-8"><div id="root"></div><script src="/test.js"></script>'); });
	const port = await listenIsolated(server);
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	const errors=[]; page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
	await page.goto(`http://127.0.0.1:${port}`);
	await page.waitForFunction(() => document.querySelector('.codemode-images img')?.naturalWidth > 0);
	await page.waitForFunction(() => document.querySelectorAll('.codemode-images [role="status"]').length === 2);
	assert.equal(await page.locator('.codemode-images button').count(), 0);
	assert.equal(await page.locator('.codemode-images a').count(), 1);
	await page.evaluate(() => window.repairPreview());
	await page.waitForFunction(() => document.querySelectorAll('.codemode-images img').length === 2 && [...document.querySelectorAll('.codemode-images img')].every(img => img.naturalWidth > 0));
	assert.equal(await page.locator('.codemode-images [role="status"]').count(), 1);
	assert.deepEqual(errors, []);
	console.log('PASS actual read-only CodemodeCard: valid preview, damaged/missing placeholders and no workspace mutation controls');
} finally { await browser?.close(); if(server) await new Promise(resolve => server.close(resolve)); rmSync(root,{recursive:true,force:true}); }
