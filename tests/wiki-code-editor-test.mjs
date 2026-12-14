import { stopFixtureServer } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
// Real Chromium regression for new fenced-code editing, line breaks and /dmk.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from "./lib/test-env.mjs";
const port = 9381, base = mkdtempSync(join(tmpdir(), 'wiki-code-editor-'));
writeFileSync(join(base, 'note.md'), '# Code\n\n```java\npublic class Original {}\n```\n\nInsert here.\n\n```mermaid\ninvalid diagram\n```\n');
writeFileSync(join(base, 'example.ts'), 'const n = 1;\n');
let server, browser;
try {
	assert.equal(await portUp(port), false);
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_TOKEN: '', PI_WEB_CWD: base, ...wikiFixtureEnv(join(base, 'data')) }, stdio: 'ignore' });
	for (let i = 0; i < 100 && !await portUp(port); i++) await new Promise(r => setTimeout(r, 100));
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	let page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	await page.goto(`http://127.0.0.1:${port}`);

	const opened = page.waitForEvent('popup');
	await openKnowledge(page, base, 'note.md');
	page = await opened;
	const editor = page.locator('.wiki-prose .fp-rich-document');
	await page.waitForFunction(() => [...(CSS.highlights.get('rich-code-keyword') ?? [])].some(range => range.toString() === 'public'));
	const failures = [], errors = [];
	page.on('pageerror', error => errors.push(error.message));
	const check = (condition, message) => { console.log(condition ? 'PASS' : 'FAIL', message); if (!condition) failures.push(message); };
	const diagram = editor.locator('pre.wiki-mermaid');
	await diagram.locator('.mermaid-block-error').waitFor();

	await diagram.click({ position: { x: 2, y: 2 } });
	assert(await diagram.evaluate(pre => pre.hasAttribute('data-frame-selected')));
	await page.keyboard.press('Backspace');
	assert.equal(await diagram.count(), 0);
	await editor.locator('p').last().fill('');
	await page.keyboard.type('/dmk');
	check(await page.getByRole('option', { name: '代码块', exact: true }).count() === 1, '/dmk matches code block');
	await editor.locator('p').last().fill('');
	await page.keyboard.type('/code');
	await page.getByRole('option', { name: '代码块', exact: true }).waitFor();
	await page.keyboard.press('Enter');
	assert.equal(await editor.locator('pre > code').count(), 2, 'code insertion directly creates a separate block');
	assert.equal(await editor.locator('select[data-code-language]').count(), 0, 'language selectors are removed');
	await page.keyboard.type('public class Demo {');
	await page.waitForFunction(() => { const code = [...document.querySelectorAll('.wiki-prose pre > code')].at(-1); return [...(CSS.highlights.get('rich-code-keyword') ?? [])].some(range => code?.contains(range.startContainer) && range.toString() === 'public'); });
	check(await editor.locator('pre').last().locator('code').evaluate(code => {
		const ranges = CSS.highlights?.get('rich-code-keyword');
		return [...(ranges ?? [])].some(range => code.contains(range.startContainer) && range.toString() === 'public')
			&& getComputedStyle(code, '::highlight(rich-code-keyword)').color !== getComputedStyle(code).color;
	}), 'new Java code highlights while typing');
	const caret = () => page.evaluate(() => {
		const range = getSelection().getRangeAt(0), rect = range.getBoundingClientRect();
		const node = range.startContainer, code = (node.nodeType === 1 ? node : node.parentElement).closest('code');
		return { y: rect.y, lineHeight: parseFloat(getComputedStyle(code).lineHeight) };
	});
	const before = await caret();
	await page.keyboard.press('Enter');
	await page.keyboard.type('x');
	const after = await caret();
	const delta = after.y - before.y;
	console.log('line geometry', { delta, lineHeight: before.lineHeight, html: await editor.locator('pre code').last().innerHTML() });
	check(Math.abs(delta - before.lineHeight) < 2, 'Enter advances exactly one line');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('return 1;');
	const code = editor.locator('pre').last().locator('code');
	check(await code.count() === 1, 'consecutive Enter keeps a single code element');
	const edited = await code.innerHTML();
	await page.evaluate(() => document.execCommand('undo'));
	check(await code.innerHTML() !== edited, 'native undo still edits highlighted code');
	await page.evaluate(() => document.execCommand('redo'));
	check(await code.innerHTML() === edited, 'native redo restores highlighted code');
	check(await code.evaluate(code => [...(CSS.highlights.get('rich-code-keyword') ?? [])].some(range => code.contains(range.startContainer) && range.toString() === 'return')), 'highlight offsets survive blank lines and redo');
	await page.keyboard.press('ControlOrMeta+s');
	await page.locator('.wiki-save-status.saved').waitFor();
	const source = readFileSync(join(base, 'note.md'), 'utf8');
	assert.doesNotMatch(source, /invalid diagram|```mermaid/);
	check(source.includes('public class Demo {\nx\n\nreturn 1;'), 'saved Markdown retains exactly one newline');
	await page.keyboard.press('Meta+s');
	for (let i = 0; i < 50 && readFileSync(join(base, 'note.md'), 'utf8') !== source; i++) await new Promise(r => setTimeout(r, 100));
	check(readFileSync(join(base, 'note.md'), 'utf8') === source, 'disk save preserves edited code and blank lines');
	check(source.includes('```java\npublic class Original {}\n```'), 'existing untouched code remains unchanged');
	await page.locator('.wiki-tree-main[title="example.ts"]').click();
	const codeEditor = page.locator('.wiki-document .fp-editor');
	await codeEditor.waitFor();
	assert(await codeEditor.isEditable());
	assert.equal(await page.locator('.wiki-code-hint').count(), 0, 'editable files must not be labelled as read-only');
	assert.equal(await codeEditor.inputValue(), 'const n = 1;\n');
	await codeEditor.fill('const n = 2;\n');
	await page.keyboard.press('ControlOrMeta+s');
	for (let i = 0; i < 50 && readFileSync(join(base, 'example.ts'), 'utf8') !== 'const n = 2;\n'; i++) await new Promise(r => setTimeout(r, 100));
	assert.equal(readFileSync(join(base, 'example.ts'), 'utf8'), 'const n = 2;\n');
	assert.deepEqual(errors, []);
	assert.deepEqual(failures, []);
	const waiting = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	await waiting.routeWebSocket('**/ws*', () => {});
	await waiting.goto(page.url());
	const status = waiting.locator('.wiki-window-body > .boot-wait');
	await status.waitFor();
	assert(await status.evaluate(el => {
		const range = document.createRange();
		range.selectNodeContents(el);
		const text = range.getBoundingClientRect(), body = el.parentElement.getBoundingClientRect();
		return Math.abs(text.x + text.width / 2 - body.x - body.width / 2) < 2
			&& Math.abs(text.y + text.height / 2 - body.y - body.height / 2) < 2;
	}), 'connection notice is centered in the Wiki body');
} finally {
	await browser?.close();
	await stopFixtureServer(server);
	rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
}
