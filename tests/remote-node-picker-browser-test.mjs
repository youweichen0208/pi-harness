import { setTimeout as sleep } from "node:timers/promises";
import { profileEnv } from "./lib/omp-profile.mjs";
/** Local UI fixture: no SSH connections or model requests. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from './lib/test-env.mjs';
const port = 9298, root = mkdtempSync(join(tmpdir(), 'pi-remote-picker-'));
let server, browser;
try {
	assert.equal(await portUp(port), false);
	server = spawn(process.execPath, ['dist/server/index.js'], { env: testEnv({ PORT: String(port), PI_WEB_TOKEN: '', PI_WEB_CWD: root, ...profileEnv(join(root, 'data')) }), stdio: 'ignore' });
	for (let i = 0; i < 150 && !await portUp(port); i++) await new Promise(r => setTimeout(r, 100));
	assert(await portUp(port));
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.setDefaultTimeout(12000);
	const errors = []; page.on('pageerror', e => errors.push(e.message));
	let nodes = [{ id: 'one', name: 'prod-01', host: '10.0.0.12' }, { id: 'two', name: 'staging-with-a-very-long-name', host: '10.0.0.13' }], nodeId, fail = false;
	const mutations = [], queries = [];
	let bound = false;
	page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
		const msg = JSON.parse(String(payload));
		if (msg.type === 'snapshot' || msg.type === 'snapshot_delta') bound = !!msg.state.omp?.ready && !msg.state.omp.tui;
	}));
	await page.route('**/api/remote-node', async route => {
		const body = route.request().postDataJSON();
		if (body.action === 'state') queries.push({ bound, conversationId: body.conversationId, sessionId: body.sessionId });
		if (body.action === 'associate') {
			mutations.push(body);
			if (fail) return route.fulfill({ status: 409, json: { error: 'Fixture: task still running' } });
			nodeId = body.nodeId || undefined;
		}
		return route.fulfill({ json: { nodes, nodeId } });
	});
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator('.inputbar').waitFor();
	for (let i = 0; !queries.length && i < 500; i++) await sleep(50);
	assert.equal(queries.length, 1);
	assert(queries[0].bound, 'SSH state requested before the OMP session was bound');
	assert.equal(queries[0].sessionId, queries[0].conversationId);
	await page.locator('.composer-tools-trigger').waitFor();
	const chooserPromise = page.waitForEvent('filechooser');
	await page.locator('.composer-tools-trigger').click();
	await page.getByRole('button', { name: '上传文件', exact: true }).click();
	await chooserPromise;
	assert.equal(await page.locator('.remote-node-picker, .composer-node-chip').count(), 0);
	const open = async () => { await page.locator('.composer-tools-trigger').click(); await page.getByRole('button', { name: '关联 SSH 节点…', exact: true }).click(); await page.locator('.remote-node-modal input[type="search"]:enabled').waitFor(); };
	await open();
	await page.keyboard.press('Escape');
	await page.locator('.remote-node-modal').waitFor({ state: 'detached' });
	assert(await page.locator('.composer-tools-trigger').evaluate(el => el === document.activeElement));
	await open();
	await page.getByRole('searchbox').fill('no-match');
	await page.getByText('没有匹配的节点').waitFor();
	await page.getByRole('searchbox').fill('10.0.0.12');
	assert.equal(await page.locator('.remote-node-modal').getByRole('radio').count(), 1);
	await page.getByRole('searchbox').fill('');
	await page.getByRole('radio', { name: 'prod-01 10.0.0.12', exact: true }).check();
	await page.getByRole('button', { name: '关联 SSH 节点', exact: true }).click();
	await page.locator('.composer-node-chip').filter({ hasText: 'prod-01' }).waitFor();
	assert.equal(mutations.length, 1);
	await page.locator('.composer-node-chip').click(); await page.getByRole('button', { name: '切换节点…', exact: true }).click();
	await page.getByRole('radio', { name: 'staging-with-a-very-long-name 10.0.0.13', exact: true }).check(); fail = true;
	await page.getByRole('button', { name: '关联 SSH 节点', exact: true }).click();
	await page.getByRole('alert').filter({ hasText: 'Fixture' }).waitFor();
	assert(await page.getByRole('radio', { name: 'staging-with-a-very-long-name 10.0.0.13', exact: true }).isChecked());
	fail = false; await page.getByRole('button', { name: '关联 SSH 节点', exact: true }).click();
	await page.locator('.composer-node-chip').filter({ hasText: 'staging' }).waitFor();
	await page.screenshot({ path: '/tmp/pi-remote-picker-desktop.png' });
	await page.setViewportSize({ width: 375, height: 812 });
	await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
	await page.evaluate(() => document.documentElement.dataset.appearance = 'dark');
	const chipBounds = await page.locator('.composer-node-chip').boundingBox();
	const sendBounds = await page.locator('.input-tools-right').boundingBox();
	assert(chipBounds.y + chipBounds.height <= sendBounds.y || chipBounds.x + chipBounds.width <= sendBounds.x, 'node chip does not overlap send controls');
	await page.locator('.composer-node-chip').click(); await page.getByRole('button', { name: '切换节点…', exact: true }).click();
	await page.locator('.remote-node-modal input[type="search"]:enabled').waitFor();
	const bounds = await page.locator('.remote-node-modal').boundingBox(); assert(bounds.x >= 0 && bounds.x + bounds.width <= 375);
	await page.screenshot({ path: '/tmp/pi-remote-picker-mobile.png' });
	await page.keyboard.press('Escape');
	await page.locator('.composer-node-chip').click(); await page.getByRole('button', { name: '解除关联', exact: true }).click();
	await page.locator('.composer-node-chip').waitFor({ state: 'detached' });
	assert.equal(nodeId, undefined);
	nodes = [];
	await page.locator('.composer-tools-trigger').click(); await page.getByRole('button', { name: '关联 SSH 节点…', exact: true }).click();
	await page.getByText('暂无已保存节点，请先在 SSH 工作台添加。').waitFor();
	assert(await page.getByRole('button', { name: '关联 SSH 节点', exact: true }).isDisabled());
	await page.getByRole('button', { name: '打开 SSH 工作台' }).click();
	await page.locator('.node-workbench').waitFor();
	assert.deepEqual(errors, []);
	console.log('PASS SSH composer: hidden default, focus restoration, associate, switch, error retention, unlink, empty state, workbench and narrow dialog');
} catch (error) {
	await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: '/tmp/pi-remote-picker-failure.png' });
	throw error;
} finally {
	await browser?.close();
	if (server && server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
	rmSync(root, { recursive: true, force: true });
}
