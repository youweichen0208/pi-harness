import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
/**
 * 运行期画面稳定：停在底部跟随流式输出时，视口只能平稳往下走——不能回退，
 * 消息流也不能「变矮」（内容被收起成占位）或单帧暴涨。
 * 同时校验窗口化：一轮长回复中途，历史消息数量不随流式增量增长。
 * 真实前端 + 隔离服务端，模型输出用 WS 路由注入（零 token）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';

const root = mkdtempSync(join(tmpdir(), 'pi-stability-'));
const at = Date.now();
const filler = 'The quick brown fox jumps over the lazy dog. '.repeat(6);
const messages = [];
for (let i = 0; i < 40; i++) {
	messages.push({ id: `u${i}`, role: 'user', timestamp: at + i * 2000, content: [{ type: 'text', text: `Q${i} ${filler}` }] });
	messages.push({ id: `a${i}`, role: 'assistant', timestamp: at + i * 2000 + 1000, content: [{ type: 'text', text: `A${i} ${filler}` }] });
}

let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, 'data'), PI_WEB_OMP_HOME: join(root, 'agent') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const errors = [];
	page.on('pageerror', error => errors.push(String(error)));
	let socket, baseline, live = 'start ', seq = 0;
	await page.routeWebSocket('**/ws', route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') {
				message.state = { ...message.state, omp: projectedOmp(message.state), messages, isStreaming: true, streamingMessage: { id: 'live', role: 'assistant', timestamp: at + 999999, content: [{ type: 'text', text: live }] } };
				baseline = message.state;
			}
			route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await page.locator('[data-msg-id="a39"]').waitFor();
	await page.waitForTimeout(800);

	const probe = () => page.evaluate(() => ({
		mounted: document.querySelectorAll('.messages > [data-lazy-id]:not(.msg-lazy-ph)').length,
		placeholders: document.querySelectorAll('.msg-lazy-ph').length,
	}));
	/** 逐帧采样视口；回退、变矮、单帧暴涨都算抖动信号。 */
	await page.evaluate(() => {
		const el = document.querySelector('.messages');
		const samples = { back: 0, worstBack: 0, shrink: 0, worstShrink: 0, growth: 0, worstGrowth: 0, frames: 0 };
		window.__samples = samples;
		window.__stopWatch = false;
		let top = el.scrollTop, height = el.scrollHeight;
		const tick = () => {
			samples.frames += 1;
			if (el.scrollTop < top - 1) { samples.back += 1; samples.worstBack = Math.max(samples.worstBack, top - el.scrollTop); }
			if (el.scrollHeight < height - 2) { samples.shrink += 1; samples.worstShrink = Math.max(samples.worstShrink, height - el.scrollHeight); }
			if (el.scrollHeight - height > 400) { samples.growth += 1; samples.worstGrowth = Math.max(samples.worstGrowth, el.scrollHeight - height); }
			top = el.scrollTop; height = el.scrollHeight;
			if (!window.__stopWatch) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});

	const stream = async (chunk) => {
		live += chunk;
		seq += 1;
		socket.send(JSON.stringify({ type: 'message_delta', conversationId: baseline.conversationId, seq, messageId: 'live', usage: null, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: chunk } }));
		await page.waitForTimeout(90);
	};
	for (let i = 0; i < 40; i++) await stream(`${filler} `);
	const midRun = await probe();
	for (let i = 0; i < 60; i++) await stream(`${filler} `);
	const lateRun = await probe();
	const samples = await page.evaluate(() => { window.__stopWatch = true; return window.__samples; });

	assert.equal(samples.back, 0, `停在底部时视口不应回退（抖动），实际 ${samples.back} 帧，最大回退 ${Math.round(samples.worstBack)}px`);
	assert.equal(samples.shrink, 0, `流式期间内容不应变矮，实际 ${samples.shrink} 帧，最大 ${Math.round(samples.worstShrink)}px`);
	// 单帧涨 400px 只可能是整块内容突然换形态（占位↔真身），普通增量远到不了。
	assert.equal(samples.growth, 0, `单帧不应暴涨，实际 ${samples.growth} 帧，最大 ${Math.round(samples.worstGrowth)}px`);
	// 窗口化必须持续生效：整轮长回复期间历史大部分是占位，挂载的真实消息有界。
	assert.ok(midRun.placeholders > 20, `长历史应大部分被占位，实际 ${midRun.placeholders} 个占位`);
	assert.ok(lateRun.mounted <= midRun.mounted + 1, `长回复后挂载条数必须有界（${midRun.mounted} → ${lateRun.mounted}）`);
	assert.deepEqual(errors, []);
	console.log(`PASS chat stability: no scroll rewind / shrink over ${samples.frames} frames, windowing stable at ${lateRun.mounted} mounted + ${lateRun.placeholders} placeholders`);
} finally {
	await browser?.close();
	await harness?.stop();
	rmSync(root, { recursive: true, force: true });
}