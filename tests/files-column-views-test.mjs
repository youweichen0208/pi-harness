import { openPanelShortcut, openWorkbenchView } from "./lib/workbench-navigation.mjs";
import { stopFixtureServer } from "./lib/isolated-server.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
/**
 * Chat and Terminal start with a clear work area. Files and Tasks share an
 * optional column without discarding expanded directories or task drafts.
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from './lib/test-env.mjs';

const port = 8977;
assert.equal(await portUp(port), false, `Port ${port} busy`);
const root = mkdtempSync(join(tmpdir(), 'pi-files-views-'));
const cwd = join(root, 'workspace');
mkdirSync(join(cwd, 'src'), { recursive: true });
writeFileSync(join(cwd, 'README.md'), '# demo\n');
writeFileSync(join(cwd, 'src', 'app.ts'), 'export const a = 1;\n');
execFileSync('git', ['init', '-q'], { cwd });

let server, browser;
try {
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_TOKEN: '', PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: join(root, 'data'), PI_WEB_OMP_HOME: join(root, 'agent') }, stdio: 'ignore' });
	for (let i = 0; i < 150 && !await portUp(port); i++) await sleep(100);
	assert(await portUp(port), 'server starts');

	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(12000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.routeWebSocket('**/ws', route => {
		const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') {
				route.send(JSON.stringify({ ...message, state: { ...message.state, omp: projectedOmp(message.state), isStreaming: false, messages: [] } }));
				return;
			}
			if (message.type !== 'snapshot_delta') route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator('.unified-nav').waitFor();
	await sleep(700);

	const drawer = page.locator('.layout > .drawer-right');
	const toggle = page.locator('.workspace-files-toggle');
	const width = async () => Math.round((await drawer.boundingBox())?.width ?? 0);
	const state = async () => ({ visible: await drawer.isVisible(), width: await width(), expanded: await drawer.locator('.pane-toggle').getAttribute('aria-expanded') });

	// The column is owned by the workbench, not by a view pane.
	assert.equal(await drawer.count(), 1, 'file column renders as a layout-row child');
	assert.equal(await page.locator('.view-pane .drawer-right').count(), 0, 'file column is not nested in a view pane');
	const tasks = page.locator('.workspace-tasks-toggle');
	const activity = page.locator('.activity-panel');
	const handle = page.locator('.layout > .resize-right');
	const closed = async () => {
		assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
		assert.equal(await tasks.getAttribute('aria-expanded'), 'false');
		assert(await drawer.isHidden() && await activity.isHidden() && await handle.isHidden());
		assert(await page.locator('.layout').evaluate(el => {
			const view = el.querySelector('.view-pane:not(.hidden)');
			return Math.abs(view.getBoundingClientRect().width - el.getBoundingClientRect().width) < 1;
		}), 'no invisible column or splitter takes up space');
	};
	await closed();
	await toggle.click();
	const chat = await state();
	assert.equal(chat.visible, true);
	assert.equal(chat.expanded, 'true');
	assert(chat.width >= 200, 'the file column keeps a usable width');
	const nestedFile = page.locator('[data-tree-node="src/app.ts"]');
	await page.locator('[data-tree-node="src"]').click();
	await nestedFile.waitFor();

	await openWorkbenchView(page, 'terminal');
	const terminal = page.locator('.terminal-view');
	await terminal.waitFor();
	assert(await drawer.isHidden() && await activity.isHidden() && await handle.isVisible());
	assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
	assert(await page.locator('.layout .workspace-tools.open .terminal-view').isVisible());
	assert(await page.locator('[data-nav-id=terminal][aria-expanded=true]').isVisible());
	await toggle.click();
	assert(await terminal.isHidden());
	await nestedFile.waitFor();
	assert.deepEqual(await state(), chat, 'Files replaces Terminal with the previously expanded tree');
	assert(await handle.isVisible());
	await tasks.click();
	await activity.locator('[data-section=todos]:focus').waitFor();
	assert(await drawer.isHidden());
	assert.equal(await tasks.getAttribute('aria-expanded'), 'true');
	assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
	assert.equal(await page.locator('.task-backdrop').count(), 0);
	assert.equal((await page.locator('.workspace-tasks').boundingBox()).width, chat.width);
	assert(await page.locator('[data-nav-id=terminal][aria-expanded=false]').isVisible());
	assert(await page.locator('[data-nav-id=chat][aria-current=page]').isVisible());
	assert(await terminal.isHidden());
	await activity.locator('.activity-new-task').click();
	const draft = activity.locator('.omp-inline-form input').first();
	await draft.fill('Keep my local draft');
	await toggle.click();
	assert(await activity.isHidden() && await nestedFile.isVisible());
	await tasks.click();
	await draft.waitFor();
	assert.equal(await draft.inputValue(), 'Keep my local draft');
	await tasks.click();
	await closed();
	await toggle.click();
	await toggle.click();
	await closed();
	await toggle.click();
	await openWorkbenchView(page, 'review');
	await page.locator('.changes-panel').waitFor();
	assert.equal(await drawer.isVisible(), false, 'Review borrows the file column while it is open');
	assert(await page.locator('.inputbox textarea').isVisible());

	await openWorkbenchView(page, 'nodes');
	await page.locator('.node-workbench').waitFor();
	assert.equal(await drawer.isVisible(), false, 'Nodes hides the project file column');
	assert.equal(await page.locator('.layout > .resize-right').isVisible(), false, 'Nodes hides the resize handle');
	assert.equal(await toggle.count(), 0, 'Nodes has no file drawer shortcut');
	await page.locator('.unified-nav .nav-settings').click();
	await page.locator('.workspace-settings-menu [data-action="tasks"]').waitFor();
	assert.equal(await page.locator('.workspace-settings-menu [data-action="files"]').count(), 0, 'Nodes omits the file action from Settings');
	await page.keyboard.press('Escape');
	await openPanelShortcut(page, 'tasks');
	await page.locator('.drawer-tasks.open .activity-panel').waitFor();
	assert(await page.locator('.node-workbench').isVisible());
	assert.equal(await drawer.isVisible(), false, 'opening tasks in Nodes does not restore files');

	await openWorkbenchView(page, 'chat');
	await closed();
	await toggle.click();
	await nestedFile.waitFor();
	assert.deepEqual(await state(), chat, 'the conversation restores the original file column');

	// The same tree becomes a drawer on narrow screens. Nodes still owns the full width.
	await page.setViewportSize({ width: 1100, height: 900 });
	await page.locator('.layout > .resize-right').waitFor();
	assert(await drawer.isVisible(), '1100px: file column stays docked');
	await page.setViewportSize({ width: 900, height: 900 });
	await drawer.locator('.fluid-drawer-close').waitFor();
	await nestedFile.waitFor();
	assert.equal(await drawer.getAttribute('role'), 'dialog', '900px: toggle opens the file drawer');
	await drawer.locator('.fluid-drawer-close').click();
	await openWorkbenchView(page, 'nodes');
	await page.locator('.node-workbench').waitFor();
	assert.equal(await toggle.count(), 0, 'the file shortcut disappears on narrow screens too');
	assert.equal(await page.locator('.drawer-backdrop:visible').count(), 0, 'no leftover drawer blocks Nodes');
	await openWorkbenchView(page, 'chat');
	await toggle.click();
	await nestedFile.waitFor();

	assert.deepEqual(errors, []);
	console.log('PASS optional Files and Tasks switch independently of views, keep drafts and leave no empty column');
} finally {
	await browser?.close().catch(() => {});
	await stopFixtureServer(server);
	rmSync(root, { recursive: true, force: true });
}
