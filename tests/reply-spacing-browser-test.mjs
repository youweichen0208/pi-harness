/** Real message rendering, no model calls: invisible actions must not create gaps. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
const root = mkdtempSync(join(tmpdir(), 'pi-reply-spacing-'));
const text = (id, value) => ({ id, role: 'assistant', timestamp: 1000, content: [{ type: 'text', text: value }] });
const call = { type: 'toolCall', id: 'cmd', name: 'bash', argumentsText: JSON.stringify({ command: 'echo fixture' }) };
const messages = [
	{ id: 'u', role: 'user', timestamp: 1000, content: [{ type: 'text', text: 'Check the fixture.' }] },
	text('before', 'The first check returned a useful result.'),
	{ id: 'command', role: 'assistant', timestamp: 1000, content: [call] },
	{ id: 'result', role: 'toolResult', toolName: 'bash', toolCallId: 'cmd', isError: false, content: [{ type: 'text', text: 'fixture' }] },
	text('after', 'The second check returned another useful result.'),
	text('final', 'All checks are now complete.'),
];
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, 'data'), PI_CODING_AGENT_DIR: join(root, 'agent') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	await page.routeWebSocket('**/ws', route => {
		const upstream = route.connectToServer(); route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') Object.assign(message.state, { piConfigured: true, messages, isStreaming: false, streamingMessage: null });
			if (message.type !== 'snapshot_delta') route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await page.locator('.msg[data-msg-id="final"]').waitFor();
	const measure = () => page.evaluate(() => {
		const box = id => document.querySelector(`.msg[data-msg-id="${id}"]`).getBoundingClientRect();
		return { beforeCommand: box('command').top - box('before').bottom, afterCommand: box('after').top - box('command').bottom, prose: box('final').top - box('after').bottom, finalY: box('final').y };
	});
	// Headless Chrome reports "no pointer" until the first input event, so a fresh page
	// renders the coarse-pointer fallback row. Send a real move first: both variants are
	// contract-correct, but only the desktop one may be measured here.
	await page.mouse.move(0, 0);
	const desktop = () => page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches);
	assert.equal(await desktop(), true, 'a mouse pointer selects the desktop reply-actions variant');
	const initial = await measure(); console.log('Message gaps:', initial);
	assert(Math.abs(initial.beforeCommand - initial.afterCommand) <= 1, 'text → command and command → text have equal spacing');
	assert(Math.abs(initial.prose - initial.afterCommand) <= 1, 'consecutive prose uses the same spacing');
	const reply = page.locator('[data-lazy-id="before"] .reply-actions');
	assert.equal(await reply.evaluate(el => getComputedStyle(el).position), 'absolute', 'reply actions float instead of taking a row');
	await page.locator('.msg[data-msg-id="before"]').hover();
	assert.equal(await reply.evaluate(el => getComputedStyle(el).opacity), '1');
	assert.deepEqual(await measure(), initial, 'hover does not move messages');
	await page.mouse.move(0, 0);
	await reply.locator('button').first().focus();
	assert.equal(await reply.evaluate(el => getComputedStyle(el).opacity), '1');
	assert.deepEqual(await measure(), initial, 'keyboard focus does not move messages');
	await page.screenshot({ path: '/tmp/pi-reply-spacing.png' });
	await page.emulateMedia({ media: 'print' });
	console.log('PASS equal prose/tool spacing and stable hover/keyboard actions');
} finally {
	await browser?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true });
}
