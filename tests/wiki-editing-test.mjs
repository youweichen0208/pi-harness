import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
import { wikiToolbar } from "./lib/wiki-toolbar.mjs";
// Wiki editing 22a: real filesystem writes, delayed acknowledgements and conflicts.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
const base = mkdtempSync(join(tmpdir(), 'wiki-editing-')), cwd = join(base, 'work');
mkdirSync(cwd);

writeFileSync(join(cwd, 'README.md'), '# Editing workbench\n\nA paragraph to select and edit.\n\n## Section\n\nAnother paragraph.\n');
writeFileSync(join(cwd, 'linked.markdown'), '# Linked Markdown\n\nLinked text.\n');
writeFileSync(join(cwd, 'other.md'), '# Other\n\nOther content.\n');

let server, browser, page, delayWrites = false, failWrite = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const disk = () => readFileSync(join(cwd, 'README.md'), 'utf8');
try {
	server = await startIsolatedHarness({ env: {
		PI_WEB_TOKEN: '', PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(base, 'data')),
	} });
	const { port } = server;
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(10000);
	const errors = []; page.on('pageerror', e => errors.push(e.message));
	const writes = [];
	await page.context().route('**/api/wiki', async route => {
		const body = route.request().postDataJSON();
		if (body.action === 'write') {
			writes.push(body);
			if (failWrite) return route.fulfill({ status: 503, json: { error: 'Temporary save failure' } });
			const response = await route.fetch();
			if (delayWrites) await sleep(1200);
			return route.fulfill({ response });
		}
		await route.continue();
	});
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator('.conn-dot.ok').first().waitFor({ state: 'attached' });
	const opened = page.context().waitForEvent("page");
	await openKnowledge(page, cwd, "README.md");
	page = await opened;
	page.setDefaultTimeout(15000);
	page.on("pageerror", e => errors.push(e.message));
	const editor = page.locator('.wiki-prose .fp-rich-document');
	await editor.waitFor();
	await page.locator(".wiki-ask-toggle").waitFor();
	const endParagraph = async () => editor.locator('p').last().evaluate(el => { el.closest('[contenteditable]').focus(); const r = document.createRange(), s = getSelection(); r.selectNodeContents(el); r.collapse(false); s.removeAllRanges(); s.addRange(r); });
	const saved = () => page.locator('.wiki-save-status.saved').waitFor();
	await endParagraph(); await page.keyboard.type(' Auto saved.'); await saved();
	assert(disk().includes('Auto saved.'));
	// A delayed write never disables editing or overwrites the newer draft.
	delayWrites = true;
	const delayed = page.waitForRequest(r => r.url().endsWith("/api/wiki") && r.method() === "POST" && r.postDataJSON()?.action === "write");
	await endParagraph(); await page.keyboard.type(' First write.');
	await delayed;
	assert.equal(await editor.getAttribute('contenteditable'), 'true');
	await page.keyboard.type(' Newer typing.'); await saved(); delayWrites = false;
	assert(disk().includes('First write. Newer typing.'));
	// Navigation flushes immediately, before the debounce, and persists the last input.
	await endParagraph(); await page.keyboard.type(' Navigate now.');
	await page.locator('.wiki-tree-row[title="other.md"]').click();
	await page.locator('.wiki-document-heading h1', { hasText: 'Other' }).waitFor();
	assert(disk().includes('Navigate now.')); assert.equal(await page.locator('.wiki-confirm').count(), 0);
	await page.locator('.wiki-tree-row[title="README.md"]').click(); await editor.waitFor();
	await page.locator('.wiki-document-heading h1', { hasText: 'Editing workbench' }).waitFor();
	// Failures retain the draft and expose retry; no automatic request storm.
	failWrite = true; await endParagraph(); await page.keyboard.type(' Retained after failure.');
	await page.getByRole('button', { name: '保存失败 · 重试', exact: true }).waitFor();
	const attempts = writes.length; await sleep(1000); assert.equal(writes.length, attempts);
	await page.locator('.wiki-tree-row[title="other.md"]').click();
	const confirm=page.locator('.wiki-confirm');await confirm.waitFor();
	assert(await confirm.evaluate(el=>el.contains(document.activeElement)),'save failure moves focus into navigation guard');
	const controls=confirm.locator('button:enabled');
	await controls.last().focus();await page.keyboard.press('Tab');assert(await controls.first().evaluate(el=>el===document.activeElement));
	await page.keyboard.press('Shift+Tab');assert(await controls.last().evaluate(el=>el===document.activeElement));
	await confirm.getByRole('button',{name:'取消',exact:true}).click();await confirm.waitFor({state:'detached'});
	assert((await editor.innerText()).includes('Retained after failure.'));

	const previousSize = page.viewportSize();
	await page.setViewportSize({ width: 320, height: 720 });
	const retry = page.getByRole("button", { name: "保存失败 · 重试", exact: true });
	assert(await retry.evaluate(el => el.offsetWidth >= 32 && el.offsetHeight >= 32 && el.getBoundingClientRect().x >= 0), "touchable retry on small displays");
	failWrite = false; await retry.click(); await saved();
	await page.setViewportSize(previousSize);
	assert(disk().includes('Retained after failure.'));
	// External edit preserves the draft, then explicitly rebases its CAS version.
	await endParagraph(); await page.keyboard.type(' My version.');
	writeFileSync(join(cwd, 'README.md'), '# External\n\nA paragraph to select and edit.\n\n## Section\n\nDisk version.\n');
	await page.keyboard.press('ControlOrMeta+s'); await page.locator('.wiki-conflict').waitFor();
	assert((await editor.innerText()).includes('My version.')); assert(disk().includes('Disk version.'));
	assert.match(await page.locator(".wiki-save-status").innerText(), /外部修改/);
	assert.equal(await page.getByRole("button", { name: "保存失败 · 重试" }).count(), 0);
	const conflict = page.locator(".wiki-conflict");
	await conflict.getByRole("button", { name: "比较两个版本" }).click();
	const comparison = page.getByRole("dialog", { name: "比较两个版本" });
	await comparison.getByText(/My version\./).first().waitFor();
	assert.match(await comparison.innerText(), /Disk version\./);
	const marked = comparison.locator("mark[aria-current=true]");
	assert.equal(await marked.count(), 2);
	assert.match(await marked.last().innerText(), /# External/);
	await comparison.getByRole("button", { name: "下一处差异" }).click();
	assert.match(await marked.first().innerText(), /My version\./);
	assert.match(await marked.last().innerText(), /Disk version\./);
	await comparison.getByRole("button", { name: "上一处差异" }).click();
	assert.match(await marked.last().innerText(), /# External/);
	await page.keyboard.press("Escape");
	await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.copiedDraft = text; } } }));
	await conflict.getByRole("button", { name: "复制我的草稿" }).click();
	assert.match(await page.evaluate(() => window.copiedDraft), /My version\./);
	await page.evaluate(() => { delete navigator.clipboard; });
	await conflict.getByRole("button", { name: "放弃草稿并重新加载" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
	assert.match(await editor.innerText(), /My version\./);
	writeFileSync(join(cwd, "README.md"), "# External\n\nAnother external edit.\n");
	await conflict.getByRole("button", { name: "保留我的版本" }).click();
	await conflict.getByText(/再次/).waitFor();
	assert.match(disk(), /Another external edit/);
	await page.getByRole('button', { name: '保留我的版本', exact: true }).click(); await saved();
	assert(disk().includes('My version.'));
	// Only the explicit discard action may replace the draft with the disk version.
	await endParagraph(); await page.keyboard.type(" To discard.");
	writeFileSync(join(cwd, "README.md"), disk() + "\n\nNew disk paragraph.\n");
	await page.keyboard.press("ControlOrMeta+s");
	await conflict.getByRole("button", { name: "放弃草稿并重新加载" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "确认放弃" }).click();
	await editor.getByText("New disk paragraph.", { exact: true }).waitFor();
	assert.doesNotMatch(await editor.innerText(), /To discard/);
	// A clean editor can accept newer disk content without a conflict.
	const cleanVersion = disk() + "\n\nExternal clean change.\n";
	writeFileSync(join(cwd, "README.md"), cleanVersion);
	await page.getByRole("button", { name: "刷新文件", exact: true }).click();
	await editor.getByText("External clean change.", { exact: true }).waitFor();
	assert.equal(await page.locator(".wiki-conflict").count(), 0);
	assert.equal(disk(), cleanVersion);
	// The icon grid exposes commands through accessible names.
	await endParagraph(); await page.keyboard.press('Enter'); await page.keyboard.type('/');
	const palette = page.locator('.wiki-slash-grid');
	await palette.waitFor();
	assert.equal(await palette.locator('.wiki-palette-format').count(), 12);
	assert.equal(await palette.locator('.wiki-palette-section').count(), 2);
	assert.equal(await palette.getByRole('option').first().getAttribute('aria-label'), '正文');
	await page.keyboard.type('dmk');
	await page.locator('.wiki-slash-menu').getByRole('option', { name: /代码块/ }).waitFor();
	await page.keyboard.press('Enter'); await page.keyboard.type('public class Demo {');
	await page.keyboard.press('Enter'); await page.keyboard.type('int n = 1;');
	assert((await editor.locator('pre code').last().innerText()).includes('Demo {\nint n = 1;'));
	await page.keyboard.press('ControlOrMeta+s'); await saved(); assert.match(disk(), /```[^\n]*\npublic class Demo \{\nint n = 1;/);
	// Space-prefixed slash and direct Markdown heading shorthand.
	await endParagraph(); await page.keyboard.type(' /bg'); await page.locator('.wiki-slash-menu').getByRole('option').waitFor(); await page.keyboard.press('Enter'); await page.locator('.wiki-table-picker').waitFor(); await page.keyboard.press('Enter'); await editor.locator('table').waitFor();
	assert.equal(await editor.locator('table tr').count(), 3); assert.equal(await editor.locator('table :is(th, td):not([data-rich-gutter])').count(), 9);
	await endParagraph(); await page.keyboard.type('#### '); await page.keyboard.type('Fourth heading');
	await editor.locator('h4', { hasText: 'Fourth heading' }).waitFor();
	// Floating selection formatting and ask Pi use the current selection.
	const selectFirst = async () => editor.locator('p').first().evaluate(el => { el.scrollIntoView({ block: "center" }); el.closest('[contenteditable]').focus(); const r = document.createRange(), s = getSelection(); r.selectNodeContents(el); s.removeAllRanges(); s.addRange(r); });
	await selectFirst(); await page.locator('.wiki-format-popover').waitFor();
	await wikiToolbar(page, '背景标记'); await page.getByRole('menuitem', { name: '黄色背景', exact: true }).click();
	await page.keyboard.press('ControlOrMeta+s'); await saved(); assert(disk().includes('<mark style="background-color: #fff3a3">'));
	await wikiToolbar(page, '背景标记'); await page.getByRole('menuitem', { name: '清除背景标记', exact: true }).click();
	await page.keyboard.press('ControlOrMeta+s'); await saved(); assert(!disk().includes('<mark style="background-color: #fff3a3">'));
	await selectFirst(); await page.screenshot({ path: '/tmp/pi-wiki-edit-selection.png' });
	await page.locator('.wiki-format-popover').getByRole('button', { name: '问 pi-harness', exact: true }).click();
	await page.waitForFunction(() => {
		const input = document.querySelector('.wiki-assistant textarea');
		return input && document.activeElement === input && input.value.includes('A paragraph');
	});
	await page.locator(".wiki-ask-toggle").click();
	await page.locator(".wiki-assistant").waitFor({ state: "hidden" });
	// Link chooser uses selected range and persists native Wiki link syntax.
	await selectFirst(); await wikiToolbar(page, '加双链');
	await page.getByRole('textbox', { name: '输入链接，或 [[ 搜索文档', exact: true }).fill('[[other');
	await page.locator('.wiki-link-results button', { hasText: 'other.md' }).click();
	await page.keyboard.press('ControlOrMeta+s'); await saved(); assert(disk().includes('[[other.md|A paragraph'));
	// Direct [[ search and the image command preserve their insertion point.
	await endParagraph(); await page.keyboard.press('Enter'); await page.keyboard.type('[[');
	await page.getByRole('dialog', { name: '加双链', exact: true }).waitFor();
	assert.equal(await page.locator('.wiki-link-results button', { hasText: 'linked.markdown' }).count(), 1);
	await page.getByRole('textbox', { name: '输入链接，或 [[ 搜索文档', exact: true }).fill('[[other');
	await page.locator('.wiki-link-results button', { hasText: 'other.md' }).click();
	await page.keyboard.press('ControlOrMeta+s'); await saved(); assert(disk().includes('[[other.md]]'));
	await endParagraph(); await page.keyboard.press('Enter');
	const [chooser] = await Promise.all([
		page.waitForEvent('filechooser'),
		(async () => {
			await page.keyboard.type('/tp');
			await page.locator('.wiki-slash-menu').getByRole('option', { name: '图片', exact: true, selected: true }).waitFor();
			await page.keyboard.press('Enter');
		})(),
	]);
	assert.equal(await chooser.element().getAttribute('accept'), 'image/*');
	await chooser.setFiles({ name: 'test.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=', 'base64') });
	await editor.locator('img').waitFor(); await page.keyboard.press('ControlOrMeta+s'); await saved();
	assert(disk().includes('![test.png](')); assert(!disk().includes('clientId='));
	await page.setViewportSize({ width: 410, height: 844 });
	await page.locator('.wiki-open-files').waitFor();
	if (await page.locator('.wiki-assistant').isVisible()) await page.locator('.wiki-ask-toggle').click();
	await endParagraph(); await page.keyboard.press('Enter'); await page.keyboard.type('/');
	await page.locator('.wiki-slash-menu').waitFor();
	// A delayed resize (e.g. mobile viewport settling as the keyboard opens)
	// must re-anchor the menu while the insertion point is still visible.
	await page.setViewportSize({ width: 390, height: 844 });
	await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	assert(await page.locator('.wiki-slash-menu').isVisible(), 'slash menu survives visible caret resize');
	const popup = await page.locator('.wiki-slash-menu').boundingBox();
	assert(popup.x >= 0 && popup.x + popup.width <= 390 && popup.y >= 0 && popup.y + popup.height <= 844);
	await page.screenshot({ path: '/tmp/pi-wiki-edit-mobile.png' });
	await page.keyboard.press('Escape'); await page.keyboard.press('ControlOrMeta+s'); await saved();
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
	assert.deepEqual(errors, []);
	console.log('PASS Wiki autosave, delayed typing, navigation flush, retry/conflict, slash, Markdown, table, selection, highlights, links and mobile');
} catch (error) {
	if (page) {
		await page.screenshot({ path: '/tmp/pi-wiki-edit-failure.png' });
		console.error(await page.locator('.wiki-error, .wiki-conflict').allTextContents());
	}
	console.error(server?.logs.slice(-2000));
	throw error;
} finally {
	await page?.context().unrouteAll({ behavior: 'ignoreErrors' });
	await browser?.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
