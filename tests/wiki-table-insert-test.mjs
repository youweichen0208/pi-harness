import { disposeElectronFixture, electronWindow } from "./lib/electron-window.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
// Actual Electron /table insertion: document sizing must survive .msg-text ancestry.
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const base = realpathSync(mkdtempSync(join(tmpdir(), 'pi-wiki-table-'))), cwd = join(base, 'workspace');
mkdirSync(cwd);
writeFileSync(join(cwd, 'README.md'), '# Table insertion\n\nInsert here.\n');

let app;
try {
	app = await electron.launch({ args: ['.', `--user-data-dir=${join(base, 'profile')}`], env: { ...testEnv(), PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(base, 'data')) } });
	const main = await electronWindow(app);
	await openKnowledge(main, cwd, "README.md");
	const page = await electronWindow(app, "wiki-window=1");
	page.on("dialog", () => {}); // beforeunload is answered by the native handler.
	await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 0; });
	const editor = page.locator('.wiki-prose .fp-rich-document');
	await editor.waitFor();
	await editor.locator('p').last().fill('');
	await page.keyboard.type('/table');
	await page.getByRole('option', { name: '插入表格', exact: true }).click();
	await page.locator('.wiki-table-grid').getByRole("button", { name: "3 列 × 3 行", exact: true }).click();
	const table = editor.locator('table').first();
	await table.waitFor();
	await editor.locator('table.rich-table-empty').waitFor(); // class applied after the onChange roundtrip
	const measure = () => table.evaluate(el => ({
		width: el.getBoundingClientRect().width,
		grid: el.querySelector('thead').getBoundingClientRect().width,
		prose: el.closest('.wiki-prose').getBoundingClientRect().width,
		empty: el.classList.contains('rich-table-empty'),
		html: el.outerHTML,
		parent: el.parentElement.outerHTML.slice(0, 160),
	}));
	const inserted = await measure();
	assert.equal(await table.locator('tr').count(), 3);
	assert.equal(await table.locator('th:not([data-rich-gutter])').count(), 3);
	assert.equal(await table.evaluate(el => getComputedStyle(el).tableLayout), 'fixed');
	assert(inserted.empty, 'fresh 3x3 template is marked empty');
	assert(inserted.width - inserted.grid <= 3, 'inserted table has empty space beside columns');
	assert(inserted.width >= inserted.prose - 3, `empty template must fill the prose width: ${JSON.stringify(inserted)}`);
	await table.locator('td:not([data-rich-gutter])').first().fill('Saved cell');
	await page.keyboard.press('ControlOrMeta+s');
	await page.locator('.wiki-save-status.saved').waitFor();
	assert(readFileSync(join(cwd, 'README.md'), 'utf8').includes('Saved cell'));
	await page.reload();
	await table.waitFor();
	const reopened = await measure();
	assert(reopened.width - reopened.grid <= 3, 'reopened table has empty space beside columns');
	assert(!reopened.empty, 'table with saved content is no longer an empty template');
	assert(Math.abs(reopened.width - reopened.prose) <= 3, 'Wiki tables retain the full prose width after saving');
	assert.equal(await table.locator('th:not([data-rich-gutter])').count(), 3, 'gutter never becomes a saved column');
	assert.equal(await table.evaluate(el => getComputedStyle(el).tableLayout), 'auto');
	assert.equal(await table.locator('td:not([data-rich-gutter])').first().textContent(), 'Saved cell');
	if (process.env.PI_TABLE_SCREENSHOT) await page.screenshot({ path: process.env.PI_TABLE_SCREENSHOT });
	console.log('PASS Electron /table -> 3x3: no blank right area, cell editing, save and reopen');
} finally { await disposeElectronFixture(app); rmSync(base, { recursive: true, force: true }); }
