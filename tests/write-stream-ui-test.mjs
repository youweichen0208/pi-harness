/**
 * write / edit 参数生成期，卡片随 message_delta 的参数预览逐段显示绿色代码，
 * 而不是等工具跑完一次性铺开。回归：docs/changes/write-edit-streaming.md。
 *
 * 零 token：真实 server + 注入的 message_delta / snapshot 序列。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';

const root = mkdtempSync(join(tmpdir(), 'pi-write-stream-'));
const at = Date.now();
const user = { id: 'u1', role: 'user', timestamp: at, content: [{ type: 'text', text: '写一个文件' }] };
const streamId = 'stream-1';
const lines = (n) => Array.from({ length: n }, (_, index) => `const v${index} = ${index};`).join('\n');
const call = (id, name, args) => ({ type: 'toolCall', id, name, ...(args ? { argumentsText: JSON.stringify(args) } : {}) });

let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, 'data'), PI_CODING_AGENT_DIR: join(root, 'agent') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	page.setDefaultTimeout(10000);
	const errors = [];
	page.on('pageerror', error => errors.push(String(error)));

	let socket, baseline, seq = 0;
	let streamContent = [];
	let settled = null;
	await page.routeWebSocket('**/ws', route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot_delta') return;
			if (message.type === 'snapshot') {
				baseline = baseline ?? message.state;
				message.state = settled ?? {
					...message.state,
					piConfigured: true,
					messages: [user],
					isStreaming: true,
					streamingMessage: { id: streamId, role: 'assistant', timestamp: at + 1, content: streamContent },
				};
			}
			route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await page.locator('.msg-user').first().waitFor();

	const send = payload => { seq += 1; socket.send(JSON.stringify({ ...payload, conversationId: baseline.conversationId, seq })); };
	// The fixture keeps the streamed content in sync so a late server snapshot
	// (attach / get_state resync) replays the same streaming message instead of
	// wiping what the deltas already painted.
	const delta = (type, toolCall) => {
		const index = streamContent.findIndex(block => block.id === toolCall.id);
		streamContent = index < 0 ? [...streamContent, toolCall] : streamContent.map((block, i) => (i === index ? toolCall : block));
		send({ type: 'message_delta', messageId: streamId, usage: null, assistantMessageEvent: { type, contentIndex: 0, toolCall } });
	};
	const card = id => page.locator(`.change-card[data-tool-call-id="${id}"]`);
	const added = id => card(id).locator('.changes-line.add').count();
	const waitForAdded = (id, n) => page.waitForFunction(([toolId, expected]) => document.querySelectorAll(`.change-card[data-tool-call-id="${toolId}"] .changes-line.add`).length === expected, [id, n]);

	// 1) 参数刚开始生成：卡片已经展开（不是折叠成一行等结果）。
	delta('toolcall_start', call('w1', 'write'));
	await card('w1').waitFor();
	assert.equal(await card('w1').locator('.change-card-body').count(), 1, '参数生成期卡片已展开');
	assert.equal(await card('w1').locator('.change-empty').count(), 1, '还没有内容时提示正在接收参数');

	// 2) write：绿色行数随参数增长逐步增加。
	delta('toolcall_delta', call('w1', 'write', { file_path: 'src/a.ts', content: lines(1) }));
	await waitForAdded('w1', 1);
	delta('toolcall_delta', call('w1', 'write', { file_path: 'src/a.ts', content: lines(4) }));
	await waitForAdded('w1', 4);
	delta('toolcall_delta', call('w1', 'write', { file_path: 'src/a.ts', content: lines(9) }));
	await waitForAdded('w1', 9);
	assert.match(await card('w1').locator('.change-counts').textContent(), /\+9/, '头部统计跟着参数增长');
	assert.match(await card('w1').locator('.change-card-head').innerText(), /src\/a\.ts/);

	// 3) 超过预览上限：仍是 12 行 + 「展开其余 N 行」，不会一次性铺满。
	delta('toolcall_delta', call('w1', 'write', { file_path: 'src/a.ts', content: lines(20) }));
	await waitForAdded('w1', 12);
	assert.equal(await card('w1').locator('.change-more').count(), 1);

	// 4) edit：替换预览随 newText 增长出现。
	delta('toolcall_start', call('e1', 'edit'));
	delta('toolcall_delta', call('e1', 'edit', { file_path: 'src/b.ts', edits: [{ oldText: 'const a = 1;', newText: 'const a = 2;' }] }));
	await card('e1').waitFor();
	await waitForAdded('e1', 1);
	delta('toolcall_delta', call('e1', 'edit', { file_path: 'src/b.ts', edits: [{ oldText: 'const a = 1;', newText: lines(3) }] }));
	await waitForAdded('e1', 3);
	assert.equal(await card('e1').locator('.changes-line.del').count(), 1, '被替换的原文保留一行');

	// 5) 工具开始执行：仍然展开；工具已结束但结果还没落盘：也不能收起（否则会闪一下）。
	send({ type: 'tool_status', toolCallId: 'w1', toolName: 'write', isError: false, running: true });
	await page.waitForTimeout(150);
	assert.equal(await card('w1').locator('.change-card-body').count(), 1, '执行中保持展开');
	send({ type: 'tool_status', toolCallId: 'w1', toolName: 'write', isError: false, running: false, durationMs: 40 });
	await page.locator('.change-card[data-tool-call-id="w1"].finished').waitFor();
	assert.equal(await card('w1').locator('.change-card-body').count(), 1, '工具已结束、结果未落盘时保持展开');

	// 5b) 调用已持久化、结果还没到，而下一条回复已经开始流式（turnContinues）：
	//     已持久化消息里的卡片同样不能收起。
	const finishing = {
		...baseline,
		rev: baseline.rev + 5,
		piConfigured: true,
		isStreaming: true,
		streamingMessage: { id: 'stream-2', role: 'assistant', timestamp: at + 5, content: [{ type: 'text', text: '写好了。' }] },
		messages: [
			user,
			{ id: 'a1', role: 'assistant', timestamp: at + 1, content: [call('w1', 'write', { file_path: 'src/a.ts', content: lines(20) })] },
		],
	};
	settled = finishing;
	socket.send(JSON.stringify({ type: 'snapshot', state: finishing }));
	await page.locator('.change-card[data-tool-call-id="w1"].finished').waitFor();
	assert.equal(await card('w1').locator('.change-card-body').count(), 1, '已持久化但结果未到时保持展开');
	const done = {
		...baseline,
		rev: baseline.rev + 10,
		piConfigured: true,
		isStreaming: false,
		streamingMessage: null,
		messages: [
			user,
			{ id: 'a1', role: 'assistant', timestamp: at + 1, content: [call('w1', 'write', { file_path: 'src/a.ts', content: lines(20) })] },
			{ id: 't1', role: 'toolResult', toolCallId: 'w1', toolName: 'write', isError: false, content: [{ type: 'text', text: 'Successfully wrote 20 lines' }] },
		],
	};
	settled = done;
	socket.send(JSON.stringify({ type: 'snapshot', state: done }));
	await page.locator('.change-card[data-tool-call-id="w1"].done').waitFor();
	assert.equal(await card('w1').locator('.changes-line.add').count(), 12, '完成态仍是 12 行预览');
	assert.equal(await card('w1').locator('.change-more').count(), 1);
	assert.equal(await card('w1').locator('.change-state.done svg.change-state-icon').count(), 1, '完成态显示工具图标');
	// 手动收起 / 展开仍然可用。
	await card('w1').locator('.change-card-toggle').click();
	assert.equal(await card('w1').locator('.change-card-body').count(), 0, '可手动收起');
	await card('w1').locator('.change-card-toggle').click();
	assert.equal(await card('w1').locator('.change-card-body').count(), 1, '可再次展开');

	// 6) 未执行的调用（消息被中止）不会显示成正在流式写入：状态是 skipped，
	//    且后面已有回复（不是对话尾部），卡片保持折叠。
	const aborted = {
		...done,
		rev: done.rev + 1,
		messages: [
			user,
			{ id: 'a2', role: 'assistant', timestamp: at + 2, stopReason: 'aborted', content: [call('w2', 'write', { file_path: 'src/c.ts', content: lines(3) })] },
			{ id: 'a3', role: 'assistant', timestamp: at + 3, content: [{ type: 'text', text: '已停止。' }] },
		],
	};
	settled = aborted;
	socket.send(JSON.stringify({ type: 'snapshot', state: aborted }));
	await card('w2').waitFor();
	assert.match(await card('w2').getAttribute('class'), /skipped/, '未执行的调用不是 pending');
	assert.equal(await card('w2').locator('.change-card-body').count(), 0, '未执行的调用保持折叠');

	assert.deepEqual(errors, [], '页面无脚本错误');
	console.log('write/edit streaming card: ok');
} finally {
	await browser?.close();
	await harness?.stop();
	rmSync(root, { recursive: true, force: true });
}
