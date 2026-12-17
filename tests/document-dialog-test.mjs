// Single-document dialog and the knowledge library share one reading canvas:
// DocumentReading supplies the header, meta chips, rich/source switch and body,
// while the dialog passes no `ask` and reopens itself on internal links.
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from './lib/test-env.mjs';

const port = 9315;
assert.equal(await portUp(port), false);
const base = mkdtempSync(join(tmpdir(), 'document-dialog-'));
const doc = '# 单文件文档\n\n正文段落，应该可以直接编辑。\n\n```js\nconst answer = 42;\n```\n\n见 [target](./target.md) 一节。\n';
const target = '# 目标文档\n\n<!-- toc -->\n- [小节](#小节)\n<!-- /toc -->\n\n## 小节\n\n被双链打开的文件。\n';
const guide = '---\ntitle: 指南\ntags: [工作台, 编辑器]\n---\n\n## 开始\n\n[跳到结尾](#结尾)\n\n' + '文档正文。\n\n'.repeat(48) + '## 结尾\n\n最后一节。\n';
writeFileSync(join(base, 'note.md'), doc);
writeFileSync(join(base, 'target.md'), target);
writeFileSync(join(base, 'guide.markdown'), guide);

let server, browser;
try {
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_TOKEN: '', PI_WEB_CWD: base, ...wikiFixtureEnv(join(base, 'data')) }, stdio: 'ignore' });
	for (let i = 0; i < 100 && !await portUp(port); i++) await new Promise(r => setTimeout(r, 100));
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
	page.setDefaultTimeout(15000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator('.conn-dot.ok').first().waitFor({ state: 'attached' });


	// Open the Markdown file through the public file tree, like a user would.
	await page.locator('.workspace-files-toggle').click();
	await page.locator('.file-name', { hasText: 'note.md' }).click();
	const dialog = page.locator('.wiki-document-dialog[open]');
	await dialog.waitFor();
	const article = dialog.locator('.wiki-document');
	const editor = article.locator('.wiki-prose .fp-rich-document');
	await editor.waitFor();

	// Same canvas as the knowledge library: wiki-* classes, DocumentReading header.
	assert.equal(await dialog.locator('.single-document-editor').count(), 1);
	const header = dialog.locator('.wiki-modal-header');
	const chat = dialog.locator('.wiki-assistant');
	const outlineToggle = header.locator('.wiki-outline-toggle');
	const focus = dialog.locator('.wiki-width-toggle');
	assert.equal(await header.locator('.fp-title-row .wiki-breadcrumb').count(), 1);
	assert.equal(await dialog.locator('.single-document-editor .fp-title-row').count(), 0);
	assert.equal(await header.locator('.wiki-save-status.saved').innerText(), '已保存');
	assert.equal(await header.locator('.wiki-ask-toggle').getAttribute('aria-label'), '问 pi-harness');
	assert.equal(await chat.locator('.wiki-assistant-header strong').innerText(), 'pi-harness');
	assert.equal(await outlineToggle.getAttribute('aria-expanded'), 'false', 'a title by itself needs no sidebar');
	// Same title source as the library: frontmatter title, then the first H1, then the filename.
	assert.equal(await article.locator('.wiki-document-heading h1').textContent(), '单文件文档');
	assert.match(await article.locator('.wiki-document-meta').innerText(), /分钟读完/, 'the dialog shows the same reading estimate as Wiki');
	assert.equal(await article.locator('.wiki-properties').count(), 0, 'frontmatter properties stay a Wiki reading feature');
	// A document without any heading keeps the filename, so the dialog never shows a blank title.
	assert.equal(await page.locator('.wiki-document-dialog[open] .fp-file-path').textContent().then(text => text.includes('note.md')), true);
	// Formatting runs through the shared single-line toolbar, not the old compact one.
	// The format toolbar is its own row below the title bar, exactly like the library's
	// document toolbar — not squeezed into the title row where it would collapse to "+".
	const toolbarRow = dialog.locator('.fp-format-bar');
	await toolbarRow.waitFor();
	const rowBox = await toolbarRow.boundingBox();
	assert(rowBox && rowBox.width > 400, `format toolbar row gets the full width: ${JSON.stringify(rowBox)}`);
	assert.equal(await toolbarRow.locator('.wiki-unified-toolbar').count(), 1);
	assert(await dialog.locator('.fp-title-row .wiki-unified-toolbar').count() === 0, 'no toolbar inside the title row');

	// The insert palette stays one screen tall: H1–H3 in the grid, H4–H6 in the toolbar overflow,
	// and no inner scrolling at a 940px-tall window.
	await editor.locator('p').last().evaluate(p => { p.closest('[contenteditable]').focus(); const range = document.createRange(); range.selectNodeContents(p); range.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(range); });
	await page.keyboard.type('/');
	const palette = dialog.locator('.wiki-slash-grid');
	await palette.waitFor();
	await page.waitForTimeout(300);
	assert.deepEqual(await palette.locator('.wiki-heading-icon').allTextContents(), ['H1', 'H2', 'H3']);
	const paletteBox = await palette.boundingBox();
	assert(paletteBox.height < 940 / 2, `palette stays under half the viewport: ${paletteBox.height}px`);
	assert.equal(await palette.locator('.fp-slash-options').evaluate(el => el.scrollHeight <= el.clientHeight + 1), true, 'palette fits without inner scrolling');
	await page.keyboard.press('Escape');
	// H4–H6 remain reachable from the toolbar overflow and still insert their block.
	await toolbarRow.getByRole('button', { name: '更多', exact: true }).click();
	assert.deepEqual(await page.getByRole('menuitem').allTextContents().then(items => items.slice(0, 3)), ['标题 4', '标题 5', '标题 6']);
	await page.getByRole('menuitem', { name: '标题 4', exact: true }).click();
	await page.waitForTimeout(300);
	assert.equal(await editor.locator('h4').count(), 1, 'H4 inserts from the overflow menu');
	assert.equal(await editor.locator('.rich-format-tools').count(), 0, 'the compact toolbar no longer doubles up');
	// No ask-pi: the dialog's chat is the main conversation, which the dialog must not drive.
	assert.equal(await article.locator('.wiki-ask-selection').count(), 0);
	assert.equal(await article.locator('[data-code-ask]').count(), 0);
	// Markdown in the dialog has one editing mode only: no preview/source pair and no source toggle.
	assert.equal(await dialog.locator('.fp-view-switch').count(), 0);
	assert.equal(await dialog.locator('.wiki-source-toggle').count(), 0, 'the source toggle is gone from the dialog');
	assert.equal(await article.evaluate(el => el.classList.contains('is-source')), false);

	// The dialog still edits in place and saves to the same file.
	await editor.locator('p').first().evaluate(p => {
		p.closest('[contenteditable]').focus();
		const range = document.createRange();
		range.selectNodeContents(p);
		range.collapse(false);
		const selection = getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
	});
	await page.keyboard.type('已编辑。');
	await page.keyboard.press('ControlOrMeta+s');
	await page.waitForFunction(() => document.querySelector('.wiki-document-dialog[open]')?.textContent?.includes('已保存') ?? false);
	assert(readFileSync(join(base, 'note.md'), 'utf8').includes('已编辑。'), 'dialog writes the document');

	// An internal link saves the draft, closes this dialog and reopens it on the target document.
	await dialog.locator('.fp-rich-document a').first().click();
	await page.waitForFunction(() => document.querySelector('.wiki-document-dialog[open] .fp-file-path')?.textContent?.includes('target.md') ?? false, undefined, { timeout: 20000 });
	await page.locator('.wiki-document-dialog[open] .wiki-document-heading h1').waitFor();
	// The reopened document shows its own heading, while the breadcrumb keeps the real path.
	assert.equal(await page.locator('.wiki-document-dialog[open] .wiki-document-heading h1').textContent(), '目标文档');
	assert.equal(await page.locator('.wiki-document-dialog[open] .fp-file-path').textContent().then(t => t.includes('target.md')), true);
	await article.locator('[data-rich-toc]').waitFor();
	assert.equal(await outlineToggle.getAttribute('aria-expanded'), 'false', 'the document already contains an index');
	await outlineToggle.click();
	await dialog.locator('.wiki-outline-link', { hasText: '小节' }).waitFor();
	await header.locator('.wiki-window-close').click();
	await dialog.waitFor({ state: 'detached' });

	// A longer .markdown file gets a live outline and metadata. Title edits stay
	// in the original frontmatter and use the same save guard as prose edits.
	await page.locator('.file-name', { hasText: 'guide.markdown' }).click();
	await dialog.locator('.wiki-outline-link', { hasText: '结尾' }).waitFor();
	assert.deepEqual(await article.locator('.wiki-meta-tag').allTextContents(), ['#工作台', '#编辑器']);
	await article.locator('.wiki-edit-title').click();
	const titleDialog = dialog.locator('.wiki-title-dialog[open]');
	await titleDialog.locator('input[type=text]').fill('新指南');
	await titleDialog.locator('button[type=submit]').click();
	await header.locator('.wiki-save-status.saved').waitFor();
	assert.equal(await article.locator('h1').first().innerText(), '新指南');
	assert.equal(readFileSync(join(base, 'guide.markdown'), 'utf8'), guide.replace('title: 指南', 'title: 新指南'));
	assert.equal(await outlineToggle.getAttribute('aria-expanded'), 'true');
	await editor.getByRole('link', { name: '跳到结尾' }).click();
	await dialog.locator('.wiki-outline-link[aria-current]', { hasText: '结尾' }).waitFor({ timeout: 2500 });
	assert.equal(await header.locator('.fp-file-path b').innerText(), 'guide.markdown');
	await dialog.locator('.wiki-outline-link', { hasText: '开始' }).click();
	await dialog.locator('.wiki-outline-link[aria-current]', { hasText: '开始' }).waitFor();
	await dialog.locator('.wiki-outline-link', { hasText: '结尾' }).click();
	await dialog.locator('.wiki-outline-link[aria-current]', { hasText: '结尾' }).waitFor();
	assert(await dialog.locator('.wiki-scroll').evaluate(el => el.scrollTop > 100));
	const draft = chat.locator('.inputbar textarea');
	await draft.fill('保留我的草稿');
	await focus.click();
	await chat.waitFor({ state: 'hidden' });
	assert.equal(await focus.getAttribute('aria-pressed'), 'true');
	assert.equal(await dialog.locator('.wiki-outline').isVisible(), false);
	await page.keyboard.press('Escape');
	await chat.waitFor();
	assert.equal(await draft.inputValue(), '保留我的草稿');
	await dialog.locator('.wiki-outline').waitFor();

	// Below the dock breakpoint, overlays must not steal tab stops or close the document.
	await page.setViewportSize({ width: 375, height: 812 });
	await dialog.locator('.single-document-editor[inert]').waitFor({ state: 'attached' });
	assert(await chat.evaluate(el => el.contains(document.activeElement)));
	assert(await header.evaluate(el => el.scrollWidth <= el.clientWidth));
	await page.keyboard.press('Escape');
	await chat.waitFor({ state: 'hidden' });
	const actions = header.locator('.fp-more');
	await actions.locator('summary').click();
	assert(await actions.getByRole('button', { name: '引用', exact: true }).isVisible());
	await page.keyboard.press('Escape');
	await actions.locator('.fp-more-actions').waitFor({ state: 'hidden' });
	assert(await header.locator('.fp-file-path').evaluate(el => el.clientWidth > 100));
	await outlineToggle.click();
	const drawer = dialog.locator('.wiki-outline-drawer[open]');
	await drawer.locator('.wiki-outline-link', { hasText: '开始' }).click();
	await drawer.waitFor({ state: 'detached' });
	await outlineToggle.click();
	await page.keyboard.press('Escape');
	await drawer.waitFor({ state: 'detached' });
	assert(await editor.isVisible());
	assert.equal(await dialog.locator('.single-document-editor[inert]').count(), 0);
	await header.locator('.wiki-window-close').click();
	await dialog.waitFor({ state: 'detached' });
	assert.equal(await page.locator('.inputbar textarea').inputValue(), '保留我的草稿');
	assert.deepEqual(errors, [], 'no page errors');
	console.log('PASS single-document dialog: Wiki header, editing, link navigation, title save, outline, focus, chat drafts and mobile overlays');
} finally {
	await browser?.close();
	if (server) { server.kill('SIGTERM'); if (server.exitCode === null) await new Promise(r => server.once('exit', r)); }
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
