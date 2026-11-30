/**
 * 运行中展开命令行时，正文不会被顶动。
 *
 * 曾经的问题：展开的 Shell 卡逐行长高（1 行 ≈129px → 6 行 ≈271px），外加输出
 * 超过 6 行时出现「展开代码」页脚再 +34px。用户停在底部看命令跑，正文就被一路
 * 顶下去——桌面版上表现为「展开那些命令时正文一直晃」。修复后运行中：
 *  - 输出区按实测行高预留 6 行（亚像素测量，不用 offsetHeight 取整）；
 *  - 运行中不出「展开代码」页脚，结束后再出现。
 * 回归见 docs/ui-design.md「运行中的命令行」。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';

const root = mkdtempSync(join(tmpdir(), 'pi-expand-jitter-'));
const at = Date.now();
const filler = 'The quick brown fox jumps over the lazy dog. '.repeat(6);
const messages = [];
for (let i = 0; i < 12; i++) {
	messages.push({ id: `u${i}`, role: 'user', timestamp: at + i * 2000, content: [{ type: 'text', text: `Q${i} ${filler}` }] });
	messages.push({ id: `a${i}`, role: 'assistant', timestamp: at + i * 2000 + 1000, content: [{ type: 'text', text: `A${i} ${filler}` }] });
}
const content = [
	{ type: 'text', text: 'Anchor paragraph before the commands.' },
	{ type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'uv python list 2>&1 | head -8' } },
];
const live = { id: 'live', role: 'assistant', timestamp: at + 999999, content, stopReason: 'stop' };

let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, 'data'), PI_CODING_AGENT_DIR: join(root, 'agent') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const errors = [];
	page.on('pageerror', error => errors.push(String(error)));
	let socket, baseline, seq = 0;
	await page.routeWebSocket('**/ws', route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') {
				baseline = message.state;
				message.state = { ...message.state, piConfigured: true, messages, isStreaming: true, streamingMessage: live };
			}
			route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await page.locator('[data-msg-id="a11"]').waitFor();
	await page.waitForTimeout(800);
	const send = payload => { seq += 1; socket.send(JSON.stringify({ ...payload, conversationId: baseline.conversationId, seq })); };

	send({ type: 'tool_status', toolCallId: 't1', toolName: 'bash', isError: false, running: true });
	await page.waitForTimeout(500);
	// 用户在运行中展开这条命令（你的场景：运行命令时点开它）。
	await page.locator('.bash-row-head').first().click();
	await page.waitForTimeout(400);

	await page.evaluate(() => {
		const anchor = [...document.querySelectorAll('.msg-text')].find(node => node.textContent.includes('Anchor paragraph'));
		const samples = { tops: [], cards: [] };
		window.__samples = samples;
		window.__stop = false;
		const tick = () => {
			samples.tops.push(Math.round(anchor.getBoundingClientRect().top));
			samples.cards.push(Math.round(document.querySelector('.bash-shell-card')?.getBoundingClientRect().height ?? 0));
			if (!window.__stop) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});

	// 输出够长，跨过 6 行上限（曾经在这里同时触发长高 + 页脚出现）。
	for (let i = 0; i < 20; i++) {
		send({ type: 'tool_delta', toolCallId: 't1', toolName: 'bash', delta: `output line ${i}\n` });
		await page.waitForTimeout(120);
	}
	const samples = await page.evaluate(() => { window.__stop = true; return window.__samples; });
	// 忽略第一帧（展开那一刻的定位），只看流式期间的稳定度。
	const tops = samples.tops.slice(2);
	const span = Math.max(...tops) - Math.min(...tops);
	const cards = new Set(samples.cards.slice(2));
	assert.ok(span <= 2, `展开的运行中命令不应顶动正文，实际位移 ${span}px（card 高度变化 ${[...cards].join('/')}）`);
	assert.equal(cards.size, 1, `运行中 Shell 卡高度应恒定，实际 ${[...cards].join('/')}`);

	// 结束后「展开代码」页脚恢复（静态布局，不再有抖动风险）。
	send({ type: 'tool_status', toolCallId: 't1', toolName: 'bash', isError: false, running: false, durationMs: 3000 });
	await page.waitForTimeout(600);
	assert.equal(await page.locator('.bash-response-card .tool-card-footer').count(), 1, '结束后应恢复展开代码页脚');
	assert.deepEqual(errors, []);
	console.log(`PASS bash expand jitter: expanded running card holds height (${[...cards][0]}px), body steady over ${tops.length} frames, footer returns after finish`);
} finally {
	await browser?.close();
	await harness?.stop();
	rmSync(root, { recursive: true, force: true });
}