import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {CHROME_PATH} from './lib/chrome.mjs';
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openWorkbenchView, workspaceFixture } from "./lib/workbench-navigation.mjs";
const root=mkdtempSync(join(tmpdir(),'pi-fluid-'));
const cwd=join(root,'pi-harness');mkdirSync(cwd);writeFileSync(join(cwd,'README.md'),'# Project\n');
const plugin=join(root,'data','plugins','polish-fixture');mkdirSync(join(plugin,'client'),{recursive:true});
writeFileSync(join(plugin,'manifest.json'),JSON.stringify({name:'Fixture view'}));
writeFileSync(join(plugin,'client','entry.mjs'),`let attempts=0;export default {mount(el){if(++attempts===1)throw new Error('fixture');el.innerHTML='<h2>Plugin recovered</h2><button>Fixture action</button>';return ()=>{el.textContent='';};}};`);
let server,browser;
try {
	server = await startIsolatedHarness({ env: workspaceFixture(join(root, "data"), [cwd]) });
	browser=await chromium.launch({executablePath:CHROME_PATH});
	mkdirSync('tests/scratch',{recursive:true});
	const page=await browser.newPage({viewport:{width:1440,height:960}});
	page.setDefaultTimeout(13000);const errors=[];page.on('pageerror',e=>errors.push(String(e)));
	await page.goto(`http://127.0.0.1:${server.port}`);

	await page.locator('.project-item.active').waitFor();
	await openWorkbenchView(page, "plugin:polish-fixture");
	await page.locator('.plugin-view-error').waitFor();
	assert.equal(await page.locator('.plugin-view-error').getAttribute('role'),'alert');
	await page.locator('.plugin-view-error button').click();
	await page.getByRole('heading',{name:'Plugin recovered'}).waitFor();
	assert.equal(await page.locator('.plugin-view-error').count(),0);
	await page.setViewportSize({width:375,height:844});
	assert(await page.getByRole('button',{name:'Fixture action'}).isVisible());
	assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
	await openWorkbenchView(page, "chat");
	await openWorkbenchView(page, "plugin:polish-fixture");
	await page.getByRole('heading',{name:'Plugin recovered'}).waitFor();
	assert.deepEqual(errors,[]);
	console.log('PASS plugin host: mount error, retry, view persistence and mobile bounds');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
