import { openWorkbenchView } from "./lib/workbench-navigation.mjs";
/** No SSH connections or model calls: exercise discovery through a local WebSocket fixture. */
import assert from 'node:assert/strict';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { profileEnv } from './lib/omp-profile.mjs';
const root = mkdtempSync(join(tmpdir(), 'pi-node-discovery-browser-'));
let server, browser, discoveries = 0;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: root, ...profileEnv(join(root, 'data')) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage(); page.setDefaultTimeout(12000);
	const errors = []; page.on('pageerror', e => errors.push(e.message));
	await page.routeWebSocket('**/ws', route => {
		const upstream = route.connectToServer();
		route.onMessage(wire => {
			const message = JSON.parse(wire.toString());
			if (message.type === 'node_request' && message.action === 'source_detect') {
				discoveries++;
				route.send(JSON.stringify({ type: 'node_event', event: 'result', requestId: message.requestId, data: { action: 'source_detect', sources: [] } }));
			} else upstream.send(wire);
		});
		upstream.onMessage(wire => route.send(wire));
	});
	await page.clock.install();
	await page.goto(`http://127.0.0.1:${server.port}`);
	await page.locator('.conn-dot.ok').first().waitFor({ state: 'attached' });
	await openWorkbenchView(page, "nodes");
	await page.locator('.node-workbench').waitFor();
	await page.waitForTimeout(100); assert(discoveries >= 1);
	await page.clock.fastForward(15000);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await page.waitForTimeout(100);
	let before = discoveries; await page.clock.fastForward(15000);
	await page.waitForTimeout(100); assert(discoveries > before);
	before = discoveries; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await page.waitForTimeout(100); assert(discoveries > before);
	await openWorkbenchView(page, "chat");
	before = discoveries; await page.clock.fastForward(60000);
	await page.waitForTimeout(100); assert.equal(discoveries, before);
	assert.deepEqual(errors, []);
	console.log('PASS node discovery UI: initial discovery, periodic discovery, focus refresh, hidden view cleanup');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
