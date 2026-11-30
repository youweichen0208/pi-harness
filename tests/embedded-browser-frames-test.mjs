import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { listenIsolated } from './lib/isolated-server.mjs';
const source = readFileSync(process.env.BROWSER_SOURCE || 'electron/embedded-browser.mjs','utf8');
const action = source.slice(source.indexOf('function pageAction('), source.indexOf('\nexport '));
// Compile only the extraction function; exercise real browser DOM and origin boundaries.
const functionSource = action.slice(0, action.indexOf('\n}\n') + 2);
let browser;
const server = createServer((req,res) => {
 res.setHeader('content-type','text/html; charset=utf-8');
 if(req.url==='/inner') return res.end('<h1>HELLO-IFRAME</h1><input aria-label="Nested field"><button>下载</button><iframe src="/deep"></iframe>');
 if(req.url==='/deep') return res.end('<p>DEEP FRAME</p>');
 res.end(`<title>outer</title><iframe src="/inner"></iframe><iframe src="http://localhost:${server.address().port}/inner"></iframe>`);
});
try {
 const port=await listenIsolated(server);
 browser=await chromium.launch({executablePath:CHROME_PATH});
 const page=await browser.newPage();
 await page.goto(`http://127.0.0.1:${port}/`);
 const run=(name,args={})=>page.evaluate(({source,name,args})=> (0,eval)(`(${source})`)(name,args,'fixture',message=>new Error(message)),{source:functionSource,name,args});
 const read=await run('read');
 assert.match(read.text,/HELLO-IFRAME/); assert.match(read.text,/DEEP FRAME/);
 assert.equal(read.frames.filter(f=>f.status==='unread').length,1);
 assert.match(read.hint,/cross-origin/);
 const field=read.elements.find(e=>e.label==='Nested field'); assert(field.frame>0);
 assert(read.elements.some(e=>e.label==='下载'));
 await run('fill',{snapshot:'fixture',element:field.id,text:'filled'});
 assert.equal(await page.frames().find(f=>f.url()===`http://127.0.0.1:${port}/inner`).locator('input').inputValue(),'filled');
 assert((await run('find',{query:'DEEP FRAME'})).matches.length);
 assert.match((await run('find',{query:'missing'})).hint,/cross-origin/);
 console.log('PASS nested frame read/find/fill and explicit cross-origin diagnostics');
} finally { await browser?.close(); await new Promise(resolve=>server.close(resolve)); }
