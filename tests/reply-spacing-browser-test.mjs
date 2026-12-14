import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
import { captureClipboard } from "./lib/chat-actions.mjs";
/** Real message rendering, no model calls: actions stay aligned with the reply and retain their size during feedback. */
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
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, 'data'), PI_WEB_OMP_HOME: join(root, 'agent') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	await page.routeWebSocket('**/ws', route => {
		const upstream = route.connectToServer(); route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') Object.assign(message.state, { omp: projectedOmp(message.state), messages, isStreaming: false, streamingMessage: null });
			if (message.type !== 'snapshot_delta') route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await page.locator('.msg[data-msg-id="final"]').waitFor();
	const measure = () => page.evaluate(() => {
		const box = id => document.querySelector(`.msg[data-msg-id="${id}"]`).getBoundingClientRect();
		return { beforeCommand: box('command').top - box('before').bottom, afterCommand: box('after').top - box('command').bottom, prose: box('final').top - box('after').bottom, finalY: box('final').y };
	});
	assert.equal(await page.locator('.reply-actions').count(), 1, 'one footer for the entire turn');
	const reply = page.locator('[data-lazy-id="final"] .reply-actions');
	const button = reply.locator('button').first();
	for (const width of [1920, 1280, 375]) {
		await page.setViewportSize({width, height: 900});
		await page.evaluate(async () => {
			await new Promise(requestAnimationFrame);
			await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
		});
		const bounds = await reply.boundingBox();
		const prose = await page.locator('.msg[data-msg-id="final"] .msg-text .md').boundingBox();
		const composer = await page.locator('.chat-composer').boundingBox();
		const icon = await button.locator('svg').first().boundingBox();
		assert(Math.abs(icon.x - prose.x) <= 2, JSON.stringify({width,bounds,prose,icon}));
		assert(composer.width <= 840);
		assert(Math.abs(composer.x - prose.x) <= 1 && Math.abs(composer.width - prose.width) <= 1, JSON.stringify({width,composer,prose}));
		assert.equal(await reply.evaluate(el => getComputedStyle(el).opacity), '1');
		assert.equal(Math.round(bounds.y - prose.y - prose.height), 9);
		const initial = await measure();
		await button.focus();
		assert.deepEqual(await measure(), initial);
		const box = await button.boundingBox();
		assert.equal(box.height, 28);
		assert.equal(box.width, 28);
		const copied = await captureClipboard(page);
		await button.press('Enter');
		assert.equal(await copied(), messages.at(-1).content[0].text);
		assert.deepEqual(await button.boundingBox(), box);
	}
	for (const theme of ['light', 'dark']) {
		const colors = await page.evaluate(appearance => {
			document.documentElement.dataset.appearance = appearance;
			const surface = (selector) => {
				for (let el = document.querySelector(selector); el; el = el.parentElement) {
					const color = getComputedStyle(el).backgroundColor;
					if (color !== 'rgba(0, 0, 0, 0)') return color;
				}
			};
			return [surface('.normal-chat-tools'), surface('.inputbar')];
		}, theme);
		assert.equal(colors[0], colors[1], theme);
	}
	await page.screenshot({ path: '/tmp/pi-reply-spacing.png' });
	await page.emulateMedia({ media: 'print' });
	console.log('PASS reply action alignment, dimensions and keyboard copy');
} finally {
	await browser?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true });
}
