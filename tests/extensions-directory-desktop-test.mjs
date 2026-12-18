/** The packaged runtime loads personal extensions from the isolated Pi directory, even with an empty PATH. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import { profileEnv } from './lib/pi-profile.mjs';
import { testEnv } from './lib/test-env.mjs';
import { openRuntimeSettings } from './lib/workbench-navigation.mjs';
const root = mkdtempSync(join(tmpdir(), 'pi-extension-directory-'));
const cwd = join(root, 'workspace'), agent = join(root, '个人 agent'), empty = join(root, 'empty-bin');
for (const dir of [cwd, agent, empty]) mkdirSync(dir);
const profile = profileEnv(join(root, 'data'), { home: agent });
const directory = join(profile.PI_CODING_AGENT_DIR, 'extensions');
mkdirSync(directory);
writeFileSync(join(directory, 'probe.ts'), 'export default function(pi) { pi.registerCommand("directory-probe", { description: "Directory fixture", async handler() {} }); }');
let app;
try {
	const executable = process.argv[2];
	app = await electron.launch({ ...(executable ? { executablePath: resolve(executable) } : {}), args: [...(executable ? [] : ['.']), `--user-data-dir=${join(root, 'profile')}`], env: testEnv({ ...profile, PI_WEB_CWD: cwd, PATH: empty, Path: empty }) });
	let page;
	for (let i = 0; i < 200; i++) { page = app.windows().find(window => window.url().startsWith('http://127.0.0.1:')); if (page) break; await sleep(100); }
	assert(page); page.setDefaultTimeout(15000);
	// Hosted Windows displays can clamp the initial window below the sidebar
	// breakpoint. Keep this directory IPC test on a deterministic desktop canvas.
	await app.evaluate(({ BrowserWindow }) => {
		const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:'));
		window.setContentSize(1440, 900); window.show(); window.focus();
	});
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
	await page.locator('.conn-dot.ok').first().waitFor({ state: 'attached' });
	const input = page.locator('.inputbar textarea');
	await input.fill('/directory-probe');
	await page.locator('.slash-item', { hasText: 'directory-probe' }).waitFor({ timeout: 30000 });
	await input.press('Escape');
	const settings = await openRuntimeSettings(page);
	assert.equal(await settings.locator('dd code').first().textContent(), profile.PI_CODING_AGENT_DIR);
	// A legacy preload client cannot request an OS folder launch through the retired inventory.
	await app.evaluate(({ shell }) => {
		globalThis.openedExtensionFolders = [];
		shell.openPath = shell.showItemInFolder = async path => { globalThis.openedExtensionFolders.push(path); return ''; };
	});
	await assert.rejects(page.evaluate(cwd => window.electronAPI.openExtensionPath({
		clientId: window.electronAPI.clientId, cwd, id: "extensions:user",
	}), cwd), /pi-extension-open-path/);
	assert.deepEqual(await app.evaluate(() => globalThis.openedExtensionFolders), []);
	console.log('PASS Desktop native personal extension discovery and retired directory IPC refusal');
} finally { await app?.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); }
