import { composerMenu } from "./lib/chat-actions.mjs";
import { stopFixtureServer } from "./lib/isolated-server.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
/** Focused browser regression for the compact composer toolbar. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from "./lib/test-env.mjs";

const port = 8996;
const root = mkdtempSync(join(tmpdir(), 'pi-composer-toolbar-'));
let server, browser;
try {
	assert.equal(await portUp(port), false);
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, 'data'), PI_WEB_OMP_HOME: join(root, 'agent') }, stdio: ['ignore', 'pipe', 'pipe'] });
	let stderr = ''; server.stderr.on('data', (chunk) => { stderr += chunk; });
	for (let i = 0; i < 80 && !await portUp(port); i++) await sleep(200);
	assert(await portUp(port), stderr);
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
	page.setDefaultTimeout(7000);
	await page.addInitScript(() => localStorage.setItem('pi-harness:lang', 'zh'));
	let socket, state;
	const sent = [];
	await page.routeWebSocket('**/ws', (route) => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage((wire) => { const msg = JSON.parse(wire.toString()); sent.push(msg); if (msg.type !== 'set_thinking') upstream.send(wire); });
		upstream.onMessage((wire) => { const msg = JSON.parse(wire.toString()); if (msg.type === 'snapshot') { if (!state) { state = msg.state; route.send(wire); } } else if (msg.type !== "snapshot_delta") route.send(wire); });
	});
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator('.inputbox textarea').waitFor();
	// 宿主未配置模型时会浮出「No models available」横幅（.notices-overlay 固定在底部），
	// 它会挡住 composer 弹出层；本用例测工具栏布局，与横幅无关，先隐藏。
	await page.addStyleTag({ content: '.notices { display: none !important; }' });
	for (let i = 0; i < 50 && !state; i++) await sleep(100);
	assert(state, 'initial snapshot');
	state = { ...state, rev: state.rev + 1, tree: state.tree ? { ...state.tree, verifying: false } : undefined, isStreaming: true, omp: { ...projectedOmp(state), webRtcAudio: false, desktopAudio: false }, stats: { ...state.stats, tokens: { input: 6, cacheRead: 94, cacheWrite: 0, output: 10 } }, model: { id: 'glm-5.3', name: 'GLM 5.3 (Volc)', provider: 'volc' }, thinkingLevel: 'high', availableThinkingLevels: ['minimal', 'medium', 'high'] };
	socket.send(JSON.stringify({ type: 'snapshot', state }));
	await page.locator('.input-tools .chip-model', { hasText: 'GLM 5.3' }).waitFor();
	assert.equal(await page.locator('.thinking-control, .delivery-control').count(), 0);
	assert.equal(await page.locator('.composer-effort-trigger').count(), 0, 'wait for native status');
	await page.locator('.input-tools-left > .dropdown .chip').click();
	assert.equal(await page.locator('.dd-thinking-levels, .dd-menu-thinking').count(), 0);
	assert.equal(sent.some((msg) => msg.type === 'set_thinking'), false);
	assert.equal(await page.locator('.model-run-settings').count(), 0, 'OMP exposes no legacy SDK run switches');
	await page.keyboard.press('Escape');
	const update = change => {
		state = { ...state, ...change, rev: state.rev + 1 };
		socket.send(JSON.stringify({ type: 'snapshot', state }));
	};
	update({ isStreaming: false, thinkingStatus: { mode: 'level', level: 'high' } });
	const effort = page.locator('.composer-effort-trigger');
	const voice = page.locator('.composer-mic');
	const add = page.locator('.composer-tools-trigger');
	const picker = page.locator('.input-tools .chip-model');
	const usage = page.locator('.usage-trigger');
	const send = page.locator('.composer-action.send');
	await effort.filter({ hasText: '高' }).waitFor();
	assert.equal(await page.locator(".chat-composer").getAttribute("data-input-mode"), "chat");
	assert(await voice.isDisabled(), "A shell without audio cannot start dictation");
	update({ omp: { ...state.omp, desktopAudio: true } });
	await page.locator(".composer-mic:enabled").waitFor();
	assert.equal(await voice.getAttribute("aria-pressed"), "false");
	await add.click();
	await page.getByRole("button", { name: "长文", exact: true }).waitFor();
	await page.keyboard.press("Escape");
	assert(await add.evaluate(el => el === document.activeElement));
	const boxes = await Promise.all([add, picker, effort, usage, voice, send].map(control => control.boundingBox()));
	for (let i = 1; i < boxes.length; i++) {
		const a = boxes[i - 1], b = boxes[i];
		assert(a.x + a.width <= b.x && Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 2, 'aligned toolbar order');
	}
	assert(await send.isDisabled());
	assert.equal(boxes.at(-1).width, 32);
	await effort.press('Enter');
	const levels = page.locator('.composer-effort-menu .dd-item');
	assert.deepEqual(await levels.allTextContents(), ['最低', '中', '高']);
	assert.equal(await page.locator('.composer-effort-menu .active').textContent(), '高');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await page.locator('.composer-effort-menu').waitFor({ state: 'detached' });
	assert.deepEqual(sent.filter(m => m.type === 'set_thinking'), [{ type: 'set_thinking', conversationId: state.conversationId, level: 'medium' }]);
	assert.equal(await effort.locator('.thinking-level-label').innerText(), '高', 'wait for OMP confirmation');
	assert(await effort.evaluate(el => document.activeElement === el));
	update({ thinkingStatus: { mode: 'level', level: 'medium' }, thinkingLevel: 'medium' });
	await effort.filter({ hasText: '中' }).waitFor();
	update({ thinkingStatus: { mode: 'single', level: 'high' }, availableThinkingLevels: ['high'], thinkingLevel: 'high' });
	await page.locator('.composer-effort-static').waitFor();
	assert.equal(await effort.count(), 0, 'single native option stays read-only');
	update({ isStreaming: true, thinkingStatus: { mode: 'auto', level: 'medium' }, availableThinkingLevels: ['auto', 'medium', 'high'], thinkingLevel: 'auto' });
	await effort.filter({ hasText: '自动' }).waitFor();
	await page.locator('.inputbox textarea').fill('顺便修改文件名');
	await page.locator('.composer-action.stop:enabled').waitFor();
	assert(await send.isEnabled(), 'Allow steering while the stop control remains available');
	assert.equal(await page.locator('.delivery-control').count(), 0);
	await page.setViewportSize({ width: 460, height: 900 });
	assert(await effort.isVisible(), 'narrow composer keeps native effort visible');
	assert.equal(await page.locator('.usage-cache-short').isVisible(), false, 'narrow composer hides cache summary');
	assert.match(await page.locator('.usage-percent').textContent(), /^(?:\d+%|—)$/, 'context percentage or unknown marker remains available');
	await page.locator('.usage-trigger .usage-context-ring').waitFor({ state: 'visible' });
	for (const [percent, level] of [[5, 'normal'], [50, 'normal'], [79.9, 'normal'], [80, 'warn'], [94.9, 'warn'], [95, 'critical']]) {
		state = { ...state, rev: state.rev + 1, stats: { ...state.stats, contextUsage: { percent, contextWindow: 10000, tokens: percent * 100 } } };
		socket.send(JSON.stringify({ type: 'snapshot', state }));
		await page.locator('.usage-trigger.' + level + ' .usage-percent', { hasText: Math.floor(percent) + '%' }).waitFor({ state: 'attached' });
		assert.equal(await page.locator('.usage-context-ring circle').last().getAttribute('stroke-dasharray'), Math.floor(percent) + ' 100');
	}
	await page.locator('.usage-trigger').hover();
	await page.locator('.usage-popover').waitFor({ state: 'visible' });
	await page.locator('.usage-popover').hover();
	assert(await page.locator('.usage-popover').isVisible(), 'details remain open while hovered');
	await page.mouse.move(0, 0);
	await page.locator('.usage-popover').waitFor({ state: 'hidden' });
	const toolbar = await page.locator('.input-tools').evaluate((element) => ({ width: element.clientWidth, content: element.scrollWidth, stop: element.querySelector('.btn.stop').getBoundingClientRect().width }));
	assert(toolbar.content <= toolbar.width + 1, `composer toolbar must fit 460px: ${JSON.stringify(toolbar)}`);
	assert(toolbar.stop === 32, 'stop button keeps its size');
	await page.setViewportSize({ width: 1500, height: 900 });
	await page.locator('.usage-trigger').click();
	await page.locator('.usage-popover .usage-cache-section').first().waitFor();
	await page.locator('.usage-trigger').click();
	for (const width of [768, 590, 512, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		assert(await picker.isVisible() && await add.isVisible() && await voice.isVisible() && await effort.isVisible());
		const size = await page.locator('.input-tools').evaluate((element) => ({ width: element.clientWidth, content: element.scrollWidth }));
		assert(size.content <= size.width + 1, `composer toolbar must fit ${width}px: ${JSON.stringify(size)}`);
	}
	await effort.click();
	const menu = await page.locator('.composer-effort-menu').boundingBox();
	assert(menu.x >= 0 && menu.x + menu.width <= 320);
	await page.keyboard.press('Escape');
	update({ isStreaming: false });
	await send.waitFor();
	await composerMenu(page, '长文');
	await page.locator('.composer-draft-bar').waitFor();
	for (const [width, height, zoom] of [[320, 390, 1], [1400, 950, 2]]) {
		await page.setViewportSize({ width, height });
		await page.evaluate(scale => { document.documentElement.style.zoom = String(scale); }, zoom);
		if (zoom > 1) {
			await page.locator('.drawer-right[data-fluid-drawer="overlay"]').waitFor({ state: 'attached' });
			assert(await page.locator('main.main').evaluate(el => el.clientWidth >= 360), 'zoom preserves a readable chat column');
		}
		await send.click({ trial: true });
		await usage.click();
		await page.locator('.usage-popover').waitFor();
		await page.keyboard.press('Escape');
		await page.mouse.move(0, 0);
		await page.locator('.usage-popover').waitFor({ state: 'hidden' });
		await picker.click();
		const modelMenu = await page.locator('.dd-menu-model').boundingBox();
		assert(modelMenu.y >= 0 && modelMenu.y + modelMenu.height <= height, 'model menu fits above draft controls');
		await page.keyboard.press('Escape');
	}
	assert.equal(sent.filter(m => m.type === 'set_thinking').length, 1);
	assert(!sent.some(m => ['prompt', 'omp_audio', 'omp_prediction', 'set_model'].includes(m.type)));
	console.log('composer toolbar UI passed');
} finally {
	await browser?.close();
	await stopFixtureServer(server);
	rmSync(root, { recursive: true, force: true });
}
