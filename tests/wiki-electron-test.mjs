import { workspaceFixture } from "./lib/workbench-navigation.mjs";
import { disposeElectronFixture, electronWindow } from "./lib/electron-window.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./lib/test-env.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
// Actual Electron/preload/backend integration; OS opening is stubbed at the shell boundary.
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const base = mkdtempSync(join(tmpdir(), 'pi-wiki-electron-')), cwd = join(base, 'wiki');
mkdirSync(cwd); writeFileSync(join(cwd, 'README.md'), '# Desktop Wiki\n\nNative workspace.'); writeFileSync(join(cwd, 'sample.bin'), Buffer.from([0, 1, 2]));
const agent = join(base, 'agent'), marker = join(base, 'local-extension-loaded'), disabledMarker = join(base, 'disabled-extension-loaded');
let app;
try {
	const env = workspaceFixture(join(base, "data"), [cwd], {
		home: agent, entries: ["chat", "wiki"], settings: { disabledExtensions: ["extension-module:disabled"] },
	});
	const extensions = join(agent, ".omp", "agent", "extensions");
	mkdirSync(extensions);
	for (const [name, path] of [["local", marker], ["disabled", disabledMarker]]) {
		writeFileSync(join(extensions, name + ".ts"), `import { writeFileSync } from "node:fs";
			export default function(pi) {
				pi.on("session_start", () => writeFileSync(${JSON.stringify(path)}, "loaded"));
			}`);
	}
	app = await electron.launch({ args: ['.', `--user-data-dir=${join(base, 'profile')}`], env: testEnv(env) });
	const page = await electronWindow(app);
	await page.waitForFunction(() => !!window.electronAPI?.appUpdate);
	assert.equal((await page.evaluate(() => window.electronAPI.appUpdate('read'))).phase, 'unsupported');
	assert.equal(await page.evaluate(async () => { try { await window.electronAPI.appUpdate('arbitrary'); return false; } catch { return true; } }), true);
	await page.locator('.project-item.active').waitFor();
	for (let n = 0; n < 120 && !existsSync(marker); n++) await sleep(100);
	assert(existsSync(marker), 'Desktop discovers user-local OMP extensions');
	assert(!existsSync(disabledMarker), 'native extension disable rules remain authoritative');
	await app.evaluate(({ BrowserWindow, shell }) => { BrowserWindow.getAllWindows()[0].setSize(1440, 950); shell.openPath = async path => { globalThis.wikiOpened = path; return ''; }; });
	assert.equal(await page.getByRole('tab', { name: 'Wiki 模式', exact: true }).count(), 0);
	await page.locator('.workspace-files-toggle').click();
	await page.locator('[data-tree-node="README.md"]').click();
	await page.locator('.wiki-document-heading h1', { hasText: 'Desktop Wiki' }).waitFor();
	// The original chat docks beside the document; the header button collapses and restores it.
	const chat = page.locator('.wiki-agent-chat'), chatToggle = page.locator('.wiki-modal-header .wiki-agent-toggle');
	await chat.waitFor();
	assert.equal(Math.round((await chat.boundingBox()).width), 400);
	await chatToggle.click(); await chat.waitFor({ state: 'hidden' });
	await chatToggle.click(); await chat.waitFor();
	await page.locator('.wiki-modal-header > button').last().click();
	await page.locator('.wiki-document-dialog').waitFor({ state: 'detached' });
	const tabs = await page.locator('.topbar .unified-nav').boundingBox();
	assert(tabs.x >= 90, 'tabs must avoid macOS traffic lights');
	await openKnowledge(page, cwd, "README.md");
	const wiki = await electronWindow(app, "wiki-window=1");
	await wiki.locator('.wiki-document-heading h1', { hasText: 'Desktop Wiki' }).waitFor();
	const sidebarFile = name => wiki.locator(`.wiki-tree-main[title="${name}"]`).click();
	await sidebarFile('sample.bin');
	await wiki.getByRole('button', { name: '用默认应用打开', exact: true }).click();
	for (let i = 0; i < 30 && !(await app.evaluate(() => globalThis.wikiOpened)); i++) await new Promise(r => setTimeout(r, 100));
	assert((await app.evaluate(() => globalThis.wikiOpened)).endsWith('sample.bin'));
	const rejected = await wiki.evaluate(async () => {
		const params = new URL(location.href).searchParams;
		try {
			await window.electronAPI.openWikiFile({ clientId: params.get("client"), cwd: params.get("cwd"), path: "../outside" });
			return false;
		} catch { return true; }
	});
	assert(rejected, 'invalid file identity is rejected');
	await sidebarFile('README.md');
	await wiki.locator('.wiki-document-heading h1', { hasText: 'Desktop Wiki' }).waitFor();
	assert.equal(await wiki.getByRole('dialog', { name: '有未保存修改' }).count(), 0, 'read-only media never creates a dirty draft');
	console.log('PASS actual Electron Wiki modal, docked chat, preload, validated default-app opening and invalid identity rejection');
} finally { await disposeElectronFixture(app); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); }
