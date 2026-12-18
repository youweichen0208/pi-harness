import { testEnv } from "./lib/test-env.mjs";
import { workspaceFixture } from "./lib/workbench-navigation.mjs";
import { disposeElectronFixture, electronWindow } from "./lib/electron-window.mjs";
// Issue #89: Electron paints the fullscreen page over the open document dialog unless it is restacked.
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const base = realpathSync(mkdtempSync(join(tmpdir(), 'pi-wiki-fullscreen-'))), cwd = join(base, 'workspace');
mkdirSync(cwd);
writeFileSync(join(cwd, 'README.md'), '# Fullscreen entry\n\n' + Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.\n\n`).join(''));

let app;
try {
	app = await electron.launch({ args: ['.', `--user-data-dir=${join(base, 'profile')}`], env: testEnv(workspaceFixture(join(base, "data"), [cwd])) });
	const page = await electronWindow(app);
	await app.evaluate(({ BrowserWindow }) => {
		const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:'));
		win.webContents.closeDevTools();
		win.show();
		win.focus();
		// In macOS Spaces the native enter event can precede the window's
		// show event. Leaving in that gap cancels the next transition.
		let hidden = false;
		globalThis.earlyExits = 0;
		win.on("hide", () => { hidden = true; });
		win.on("show", () => { hidden = false; });
		win.on("leave-html-full-screen", () => { if (hidden) globalThis.earlyExits++; });
	});
	await page.locator('.workspace-files-toggle').click();
	await page.locator('[data-tree-node="README.md"]').click();
	await page.locator('.wiki-document-dialog[open]').waitFor();
	await page.locator('.wiki-prose .fp-rich-document').waitFor();
	await page.locator('.single-document-editor .wiki-scroll').evaluate(el => { el.scrollTop = 300; el.style.background = 'rgb(0, 255, 0)'; });
	// macOS ignores leaving fullscreen mid-animation; enter-full-screen fires once the window has settled.
	const fullscreenEvent = name => app.evaluate(({ BrowserWindow }, event) => new Promise(resolve => {
		const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:'));
		// AppKit can emit leave-full-screen while the previous Space is still
		// hidden. Starting the next native transition then cancels it immediately.
		let hidden = false, received = false;
		const finish = ok => {
			clearTimeout(timer);
			win.off(event, seen);
			win.off("hide", hide);
			win.off("show", show);
			resolve(ok);
		};
		const hide = () => { hidden = true; };
		const show = () => { hidden = false; if (received) finish(true); };
		const seen = () => { received = true; if (!hidden) finish(true); };
		const timer = setTimeout(() => finish(false), 15000);
		win.on("hide", hide);
		win.on("show", show);
		win.once(event, seen);
	}), name);
	const entered = fullscreenEvent('enter-full-screen');
	await page.getByRole('button', { name: '全屏显示文档', exact: true }).click();
	await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
	assert(await entered, "native fullscreen entry timed out");
	// Hit-testing already reaches the dialog; only the painted pixels show the page covering it.
	const visible = () => app.evaluate(async ({ BrowserWindow }) => {
		const image = await BrowserWindow.getAllWindows()[0].capturePage(), { width, height } = image.getSize(), bitmap = image.toBitmap(), at = (Math.floor(height / 2) * width + Math.floor(width / 4)) * 4;
		return bitmap[at] < 40 && bitmap[at + 1] > 200 && bitmap[at + 2] < 40; // BGRA green
	});
	let painted = false;
	for (let i = 0; i < 30 && !(painted = await visible()); i++) await new Promise(r => setTimeout(r, 100));
	assert(painted, 'fullscreen document dialog is painted above the page');
	assert.equal(await page.locator('.single-document-editor .wiki-scroll').evaluate(el => el.scrollTop), 300);
	const left = () => fullscreenEvent('leave-full-screen');
	let leaving = left();
	await page.getByRole('button', { name: '退出全屏', exact: true }).click();
	await page.waitForFunction(() => !document.fullscreenElement);
	assert(await leaving, "native fullscreen exit timed out");
	assert(await page.locator('.wiki-document-dialog').evaluate(el => el.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2))));
	// Restoring or closing during the enter animation still leaves once the window settles.
	for (const leave of [() => page.getByRole('button', { name: '退出全屏', exact: true }).click(), () => page.locator('.wiki-modal-header > button').last().click()]) {
		leaving = left();
		await page.getByRole('button', { name: '全屏显示文档', exact: true }).click();
		await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
		await leave();
		await page.waitForFunction(() => !document.fullscreenElement);
		assert(await leaving, "native fullscreen exit timed out");
		assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen()), false);
		if (process.platform === "darwin") {
			assert.equal(await app.evaluate(() => globalThis.earlyExits), 0, "document exited before its fullscreen Space was visible");
		}
	}
	await page.locator('.wiki-document-dialog').waitFor({ state: 'detached' });
	console.log('PASS Electron document fullscreen keeps the dialog visible and leaves even mid-animation');
} finally { await disposeElectronFixture(app); rmSync(base, { recursive: true, force: true, maxRetries: 15 }); }
