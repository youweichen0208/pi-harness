import { openKnowledge } from "./lib/open-knowledge.mjs";
// Wiki tree media files open as read-only previews without binding a document
// conversation (issue #119): no error, the chat stays usable, and switching
// back to the document restores its own conversation. No model calls.
import { stopFixtureServer } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from "./lib/test-env.mjs";

const port = 9354;
assert.equal(await portUp(port), false);
const base = mkdtempSync(join(tmpdir(), 'wiki-media-preview-'));
writeFileSync(join(base, 'doc.md'), '# 构建日志排查\n\n正文。\n');
copyFileSync(join(import.meta.dirname, '../build/icon.png'), join(base, 'shot.png'));

const binary = Buffer.from([0, 25, 244, 0, 255]);
writeFileSync(join(base, 'sample.bin'), binary);
let server, browser;
try {
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_TOKEN: '', PI_WEB_CWD: base, ...wikiFixtureEnv(join(base, 'data')) }, stdio: 'ignore' });
	for (let i = 0; i < 100 && !await portUp(port); i++) await new Promise(r => setTimeout(r, 100));
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	await page.setContent('<h1>Local media preview</h1>');
	await page.pdf({ path: join(base, 'sample.pdf') });
	page.setDefaultTimeout(10000);
	const errors = []; page.on('pageerror', error => errors.push(error.message));
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator('.conn-dot.ok').first().waitFor({ state: 'attached' });
	const popupPromise = context.waitForEvent('page');
	await openKnowledge(page, base, 'doc.md');
	const popup = await popupPromise;
	popup.setDefaultTimeout(10000);
	popup.on('pageerror', error => errors.push(error.message));
	await popup.locator('.wiki-prose .fp-rich-document').waitFor();

	// 1. Clicking an image in the tree opens the read-only preview, no error.
	await popup.locator('.wiki-tree-row', { hasText: 'shot.png' }).locator('.wiki-tree-main').click();
	const image = popup.locator('.wiki-document img.wiki-image');
	await image.waitFor();
	assert.equal((await image.getAttribute('src'))?.includes('/api/wiki-media'), true);
	await image.evaluate(el => el.decode());
	assert(await image.evaluate(el => el.naturalWidth > 0));
	await image.click();
	await popup.locator('.wiki-image-zoom').waitFor();
	await popup.keyboard.press('Escape');
	await popup.locator('.wiki-image-zoom').waitFor({ state: 'detached' });
	assert.equal(await popup.locator('.wiki-error').count(), 0);
	assert.equal(await popup.locator('.notice-error').count(), 0);
	assert.equal(new URL(popup.url()).searchParams.get('doc'), 'shot.png');

	// 2. Media previews carry no text context: no current-file chip, but the
	// chat composer stays enabled (the document conversation is still attached).
	const composer = popup.locator('.wiki-assistant .inputbox textarea');
	if (!await composer.isVisible()) await popup.locator('.wiki-ask-toggle').click();
	await composer.waitFor();
	assert.equal(await composer.isDisabled(), false);
	assert.equal(await popup.locator('.wiki-assistant .inputbox .current-file').count(), 0);

	// The PDF and byte download use the same workspace-bound media route.
	const open = name => popup.locator('.wiki-tree-main[title="' + name + '"]').click();
	const pdfRequest = popup.waitForResponse(response => {
		const url = new URL(response.url());
		return url.pathname === '/api/wiki-media' && url.searchParams.get('path') === 'sample.pdf';
	});
	await open('sample.pdf');
	await popup.locator('iframe.wiki-pdf[title="sample.pdf"]').waitFor();
	const pdf = await pdfRequest;
	assert(pdf.ok());
	assert.match(pdf.headers()['content-type'], /application\/pdf/);
	await open('sample.bin');
	const link = popup.locator('.wiki-document a[download]');
	await link.waitFor();
	assert.equal(await popup.locator('.wiki-document [contenteditable=true]').count(), 0);
	const downloadPromise = popup.waitForEvent('download');
	await link.click();
	const download = await downloadPromise;
	assert.equal(download.suggestedFilename(), 'sample.bin');
	assert.deepEqual(readFileSync(await download.path()), binary);

	// 3. Switching back to the document restores the editor and its conversation.
	await popup.locator('.wiki-tree-row', { hasText: 'doc.md' }).locator('.wiki-tree-main').click();
	await popup.locator('.wiki-prose .fp-rich-document').waitFor();
	assert.equal(await popup.locator('.wiki-error').count(), 0);
	assert.equal(new URL(popup.url()).searchParams.get('doc'), 'doc.md');

	assert.deepEqual(errors, []);
} finally {
	if (browser) await browser.close();
	await stopFixtureServer(server);
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
