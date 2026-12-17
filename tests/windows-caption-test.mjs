import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
import { profileEnv } from "./lib/omp-profile.mjs";
const root = mkdtempSync(join(tmpdir(), 'pi-caption-'));
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: root, ...profileEnv(join(root, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	await page.addInitScript(() => {
		window.captionActions = [];
		window.electronAPI = { platform: 'win32', windowAction: action => window.captionActions.push(action), onWindowState: callback => { window.emitWindowState = callback; callback({ maximized: false, fullscreen: false }); return () => {}; } };
	});
	await page.goto(`http://127.0.0.1:${server.port}`);
	await page.locator('.desktop-window-controls').waitFor();
	for (const width of [1440, 900, 800, 768]) {
		await page.setViewportSize({ width, height: 900 });
		const box = await page.locator('.desktop-window-controls').boundingBox();
		assert.deepEqual(box, { x: 13, y: 10, width: 72, height: 28 });
		const firstControl = page.locator('.project-panel-toggle:visible, .topbar .brand > .panel-toggle:visible').first();
		if (await firstControl.isVisible()) assert((await firstControl.boundingBox()).x >= box.x + box.width);
		for (const button of await page.locator('.desktop-window-controls button').all()) {
			await button.click({ trial: true });
			assert.deepEqual(await button.evaluate(el => {
				const circle = getComputedStyle(el, '::before');
				return [el.offsetWidth, el.offsetHeight, circle.width, circle.height, getComputedStyle(el).webkitAppRegion];
			}), [24, 28, '14px', '14px', 'no-drag']);
		}
	}
	const buttons = page.locator('.desktop-window-controls button');
	for (let i = 0; i < 3; i++) await buttons.nth(i).click();
	assert.deepEqual(await page.evaluate(() => window.captionActions), ['close', 'minimize', 'toggle-maximize']);
	const maximize = await buttons.last().getAttribute('aria-label');
	await page.evaluate(() => window.emitWindowState({ maximized: true, fullscreen: false }));
	await page.waitForFunction(label => document.querySelector('.desktop-window-zoom').ariaLabel !== label, maximize);
	await buttons.last().focus();
	await page.keyboard.press('Enter');
	assert.deepEqual(await page.evaluate(() => window.captionActions), ['close', 'minimize', 'toggle-maximize', 'toggle-maximize']);
	console.log('PASS Windows caption position, sizes and action order at four viewport widths (mock desktop bridge)');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true });
}
