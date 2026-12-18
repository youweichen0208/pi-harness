import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { selectTableFrame } from "./lib/table-frame.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
const root = mkdtempSync(join(tmpdir(),'rich-notes-'));
const token = "rich-notes-test";
let server, browser, base;
const sleep = ms => new Promise(r => setTimeout(r,ms));
const api = (path, method = 'GET', body) => fetch(`${base}${path}?token=${token}`,{method,headers:{'Content-Type':'application/json'},body:body === undefined ? undefined : JSON.stringify(body)});
async function until(fn) { for(let i=0;i<100;i++) { if(await fn()) return; await sleep(100); } throw Error('Condition timeout'); }
try {
	server = await startIsolatedHarness({ env: { PI_WEB_TOKEN: token, PI_WEB_CWD: root, ...profileEnv(join(root, "data"), { models: { providers: {} } }) } });
	base = "http://127.0.0.1:" + server.port;
	const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZioAAAAASUVORK5CYII=';
	assert.equal((await api('/api/notes/assets','POST',{data:Buffer.from('<svg/>').toString('base64')})).status,400);
	const image = await (await api('/api/notes/assets','POST',{data:png})).json();
	assert.equal((await api(image.path)).status,200);
	assert.equal((await fetch(`${base}${image.path}`)).status,401);
	assert.equal((await api('/api/link-preview','POST',{url:`${base}/api/health`})).status,422);
	assert.equal((await api('/api/link-preview','POST',{url:'http://[::1]/'})).status,422);
	let note = (await (await api('/api/notes','POST',{title:'Shared editor',body:'Hello mixed 中文\n\n- First\n- Second\n\n> [!TIP]\n> Green\n\n> [!WARNING]\n> Yellow\n',pinned:false})).json()).note;
	const read = async()=> (await (await api(`/api/notes/${note.id}`)).json()).note;
	browser=await chromium.launch({executablePath:CHROME_PATH,headless:true});
	const page=await browser.newPage({viewport:{width:1440,height:1000}}); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
	await page.goto(`${base}/?token=${token}`); await page.locator('.setup-modal .modal-head > button').click();
	await page.getByRole('button',{name:'小记',exact:true}).click(); await page.locator('.note-list-item').first().click();
	const editor=page.locator('.notes-editor .fp-rich-document');
	await editor.waitFor();
	assert.equal(await editor.locator('[data-rich-highlight="tip"]').count(),1);
	assert.equal(await editor.locator('[data-rich-highlight="warning"]').count(),1);
	async function select(selector) { await editor.locator(selector).first().evaluate(el=> { const root=el.closest('[contenteditable]');root.focus();const range=document.createRange();range.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(range); }); await sleep(50); }
	await page.locator('.rich-format-tools').getByRole('button',{name:'更多',exact:true}).click();
	await select('[data-rich-highlight=tip] p'); await page.getByLabel('基础元素',{exact:true}).selectOption('glk');
	await until(async()=> (await read()).body.includes('[!NOTE]'));
	assert.equal(await editor.locator('[data-rich-highlight=tip]').count(),0);
	assert.equal((await read()).body.includes('[!TIP]'),false);
	await select('p'); await page.getByLabel('字号',{exact:true}).selectOption({ label: '24px' });
	await until(async()=> (await read()).body.includes('font-size: 24px'));
	await select('p'); await page.getByRole('button',{name:'下划线',exact:true}).click();
	await until(async()=> /<u>|text-decoration/.test((await read()).body));
	await page.getByRole('button',{name:'预览',exact:true}).click();
	assert.equal(await page.locator('.notes-preview span').first().evaluate(el=>getComputedStyle(el).fontSize),'24px');
	await page.getByRole('button',{name:'编辑',exact:true}).click();
	await select('li:nth-child(2)'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('Tab');
	await until(async()=> /\n\s{2,}[-*]\s+Second/.test((await read()).body));
	// Insert and edit a disclosure block, then reopen through the shared codec.
	await editor.evaluate(root => {root.focus();const range=document.createRange();range.selectNodeContents(root);range.collapse(false);getSelection().removeAllRanges();getSelection().addRange(range);}); await sleep(50);
	await page.getByLabel('基础元素',{exact:true}).selectOption('collapse');
	await editor.locator('[data-rich-summary]').fill('折叠标题');
	await editor.locator('[data-rich-collapse-body] p').fill('Hidden body');
	await until(async()=> (await read()).body.includes('Hidden body'));
	await page.getByRole('button',{name:'预览',exact:true}).click();
	await page.locator('.notes-preview summary').click(); assert.equal(await page.locator('.notes-preview details p').innerText(),'Hidden body');
	const beforeToggle=(await read()).version; await page.locator('.notes-preview summary').click(); await sleep(750); assert.equal((await read()).version,beforeToggle);
	await page.getByRole('button',{name:'编辑',exact:true}).click();
	await editor.evaluate(root => {root.focus();const range=document.createRange();range.selectNodeContents(root);range.collapse(false);getSelection().removeAllRanges();getSelection().addRange(range);}); await sleep(50);
	await page.getByLabel('基础元素',{exact:true}).selectOption('tp');
	await page.locator('.notes-editor input[type=file]').setInputFiles({name:'pixel.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
	await until(async()=> (await read()).body.includes('/api/notes/assets/'));
	// Explicit fetch, then immutable card snapshot with local cover.
	await page.route('**/api/link-preview*',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({url:'https://example.com/a',title:'Example title',description:'Snapshot',imageData:png})}));
	await editor.evaluate(root => {root.focus();const range=document.createRange();range.selectNodeContents(root);range.collapse(false);getSelection().removeAllRanges();getSelection().addRange(range);}); await sleep(50);
	await page.getByLabel('基础元素',{exact:true}).selectOption('card');
	await page.getByLabel('输入链接，或 [[ 搜索文档',{exact:true}).fill('https://example.com/a'); await page.getByRole('button',{name:'获取网页信息',exact:true}).click();
	await until(async()=>await page.getByLabel('卡片标题',{exact:true}).inputValue()==='Example title');
	await page.getByRole('button',{name:'插入链接',exact:true}).click();
	await until(async()=> (await read()).body.includes('data-rich-card="1"'));
	await page.getByRole('button',{name:'预览',exact:true}).click(); await page.locator('.notes-preview details').evaluateAll(nodes => nodes.forEach(node => node.open = true)); assert.equal(await page.locator('.notes-preview figure a').innerText(),'Example title');
	mkdirSync('tests/scratch',{recursive:true}); await page.screenshot({path:'tests/scratch/rich-notes-desktop.png',fullPage:true});
	// Shared assets survive deleting the original note, including after server restart (API suite covers restart).
	note=await read();const copy=(await (await api('/api/notes','POST',{title:'Copy',body:note.body,pinned:false})).json()).note;
	assert.equal((await api(`/api/notes/${note.id}`,'DELETE',{version:note.version})).status,200);
	const asset=copy.body.match(/\/api\/notes\/assets\/[a-f0-9-]+/)[0]; assert.equal((await api(asset)).status,200);
	// Exercise formatting transactions and literal unknown HTML on a separate document.
	let formatting = (await (await api('/api/notes','POST',{title:'Formatting',body:'Alpha 中文\n\nBeta target\n\n<script>window.richUnsafe = true</script>\n',pinned:false})).json()).note;
	const readFormatting = async () => (await (await api(`/api/notes/${formatting.id}`)).json()).note;
	await page.reload(); await page.locator('.setup-modal .modal-head > button').click(); await page.getByRole('button',{name:'小记',exact:true}).click(); await page.locator('.note-list-item',{hasText:'Formatting'}).click();
	await page.locator('.rich-format-tools').getByRole('button',{name:'更多',exact:true}).click();
	await select('p'); await page.getByLabel('对齐',{exact:true}).selectOption('center');
	await until(async()=> (await readFormatting()).body.includes('text-align: center'));
	await select('p'); await page.getByLabel('行距',{exact:true}).selectOption('2');
	await until(async()=> (await readFormatting()).body.includes('line-height: 2'));
	await select('p'); await page.getByRole('button',{name:'粗体',exact:true}).click();
	assert.equal(await page.evaluate(()=>window.richUnsafe),undefined);
	await until(async()=> (await readFormatting()).body.includes('<script>window.richUnsafe = true</script>'));
	// Whole-table selection supports native delete/undo/redo and preserves column alignment.
	await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
	await page.getByLabel('小记正文',{exact:true}).fill('| A | B |\n| --- | --- |\n| one | two |\n');
	await page.getByRole('button',{name:'富文本',exact:true}).click();
	await editor.locator('td:not([data-rich-gutter])').first().click();
	const rows = await editor.locator('tr').count();
	// Whole-table selection is the frame gesture (ui-design.md): click 6px inside the border.
	await selectTableFrame(page, editor.locator('table').first());
	await page.keyboard.press('Backspace');
	assert.equal(await editor.locator('tr').count(),0);
	await page.getByRole('button',{name:'撤销',exact:true}).click();
	assert.equal(await editor.locator('tr').count(),rows);
	await page.getByRole('button',{name:'重做',exact:true}).click();
	assert.equal(await editor.locator('tr').count(),0);
	await page.getByRole('button',{name:'撤销',exact:true}).click();
	assert.equal(await editor.locator('tr').count(),rows);
	await editor.locator('td:not([data-rich-gutter])').first().click();
	await page.locator('.rich-format-tools').getByRole('button',{name:'更多',exact:true}).click();
	await page.getByLabel('对齐',{exact:true}).selectOption('right');
	await until(async()=> /-+:/.test((await readFormatting()).body));
	await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
	await page.getByLabel('小记正文',{exact:true}).fill('<details data-rich-collapse=""><summary>Unwrap title</summary><p>Unwrap body</p></details>');
	await page.getByRole('button',{name:'富文本',exact:true}).click();
	await page.locator('.rich-format-tools').getByRole('button',{name:'更多',exact:true}).click();
	await select('[data-rich-summary]'); await page.getByRole('button',{name:'转为普通段落',exact:true}).click();
	assert.equal(await editor.locator('[data-rich-collapse]').count(),0);
	await until(async()=> (await readFormatting()).body.includes('Unwrap body') && !(await readFormatting()).body.includes('data-rich-collapse'));
	await page.getByRole('button',{name:'预览',exact:true}).click();
	await page.setViewportSize({width:600,height:800}); await page.evaluate(()=>document.documentElement.dataset.appearance='dark');
	mkdirSync('tests/scratch',{recursive:true});await page.screenshot({path:'tests/scratch/rich-notes-mobile.png',fullPage:true});
	assert.deepEqual(errors,[]);console.log('PASS rich Notes: formats, alignment, table undo, safe HTML, nesting, disclosure, preview, assets, cards, copy survival, narrow/dark');
} catch (error) { console.error(server?.logs.slice(-3000)); throw error; }
finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true });
}
