import { openTaskPanel } from "./lib/open-task-panel.mjs";
/** Real UI with isolated snapshots; no model requests. Run after npm run build. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
import { deriveTaskProgress } from '../dist/server/task-progress.js';

const root = mkdtempSync(join(tmpdir(), 'pi-task-panel-'));
const user = { id: 'u', role: 'user', content: [{ type: 'text', text: 'Inspect files and run checks' }] };
const calls = (name, prefix, count) => Array.from({ length: count }, (_, i) => ({ type: 'toolCall', id: `${prefix}${i}`, name, argumentsText: JSON.stringify(name === 'read' ? { path: `file-${i}.ts` } : { command: `npm test -- check-${i}` }) }));
const readCalls = calls('read', 'read-', 7), commands = calls('bash', 'cmd-', 6);
const records = [user, { id: 'reads', role: 'assistant', content: readCalls }, ...readCalls.map(call => ({ id: `result-${call.id}`, role: 'toolResult', toolCallId: call.id, toolName: call.name, content: [{ type: 'text', text: 'export const value = true;' }] })), { id: 'commands', role: 'assistant', content: commands }, ...commands.map(call => ({ id: `result-${call.id}`, role: 'toolResult', toolCallId: call.id, toolName: call.name, content: [{ type: 'text', text: 'ok' }] }))];
for (let i = 0; i < 7; i++) writeFileSync(join(root, `file-${i}.ts`), 'export const value = true;\n');
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_CODING_AGENT_DIR: join(root, 'agent'), PI_WEB_DATA_DIR: join(root, 'data') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	mkdirSync('tests/scratch', { recursive: true });
	for (const [platform, width, lang, theme] of [['web', 1400, 'zh', 'warm'], ['darwin', 900, 'zh', 'graphite'], ['win32', 900, 'en', 'warm'], ['web', 390, 'en', 'warm']]) {
		const page = await browser.newPage({ viewport: { width, height: 950 }, reducedMotion: 'reduce' });
		page.setDefaultTimeout(7000);
		const errors = [], sent = [];
		page.on('pageerror', error => errors.push(error.message));
		let socket, base, revision = 0, messages = [], running = false, engineeringTodo = null, backgroundCommands = [], taskOverride, projection, conversationId;
		const send = () => {
			const id = conversationId ?? base.conversationId;
			const task = taskOverride === null ? null : { ...deriveTaskProgress(id, messages, null, running), ...taskOverride };
			socket.send(JSON.stringify({ type: 'snapshot', state: { ...base, conversationId: id, rev: ++revision, messages, streamingMessage: null, isStreaming: running, piConfigured: true, engineeringTodo, engineeringRequestId: null, backgroundCommands, taskProgress: task?.id ? task : null, codemode: projection } }));
		};
		await page.routeWebSocket('**/ws', route => {
			socket = route;
			const upstream = route.connectToServer();
			route.onMessage(raw => { const message = JSON.parse(String(raw)); sent.push(message); assert.notEqual(message.type, 'prompt', 'test must not call a model'); upstream.send(raw); });
			upstream.onMessage(raw => { const message = JSON.parse(String(raw)); if (message.type === 'snapshot') { base = message.state; revision = Math.max(revision, base.rev); send(); } else if (message.type !== 'snapshot_delta') route.send(raw); });
		});
		await page.addInitScript(({ platform, lang, theme }) => {
			if (platform !== 'web') window.electronAPI = { platform, windowAction() {}, onWindowState() { return () => {}; } };
			localStorage.setItem('pi-left-collapsed', 'true'); localStorage.setItem('pi-harness:lang', lang); localStorage.setItem('pi-harness:theme', theme);
			window.taskJumps = []; window.addEventListener('pi:jump-tool', event => window.taskJumps.push(event.detail));
		}, { platform, lang, theme });
		await page.goto(`http://127.0.0.1:${harness.port}`);
		await page.locator('textarea:not([disabled])').first().waitFor();
		// Narrow layouts expose the sidebar through the existing task entry once running.
		messages = width < 1000 ? records : [user]; running = true; send();
		await openTaskPanel(page, lang);
		const panel = page.locator('.task-progress:visible');
		messages = [user]; send();
		await panel.locator(".task-section").waitFor({state:"detached"});
		await panel.getByText(lang === "zh" ? "暂无任务" : "No tasks to show", { exact: true }).waitFor();
		assert.equal(await panel.locator('.task-section').count(), 0);
		running = false; messages = []; send();
		const list = { taskId: 'B', revision: 1, items: [
			{ id: '1', status: 'completed', title: 'Completed check' },
			{ id: '2', status: 'in_progress', title: 'Active check' },
			{ id: '3', status: 'cancelled', title: 'Cancelled check' },
		] };
		engineeringTodo = list; send();
		await panel.getByText(lang === 'zh' ? '已完成 1/2' : 'Completed 1/2').waitFor();
		assert.equal(await panel.locator('.task-section').count(), 1);
		assert.equal(await panel.locator('.task-panel-empty').count(), 0);
		const drawer = panel.locator('.engineering-list > button');
		await drawer.click(); assert.equal(await panel.locator('.task-outcomes').count(), 0);
		await drawer.click();
		engineeringTodo = { ...list, items: list.items.map(i => ({ ...i, status: 'cancelled' })) }; send();
		await drawer.getByText(lang === 'zh' ? '已取消' : 'Cancelled').waitFor();
		const settled = { id: 'cmd-0', assistantEntryId: 'source', engineeringTaskId: 'B', command: 'npm test', detachedAt: 200, startedAt: 100, endedAt: 1100, state: 'done', output: '', cursor: 0 };
		backgroundCommands = [settled, { ...settled, id: 'other', nodeId: 'node-1', engineeringTaskId: 'A', state: 'background', endedAt: undefined },
			...Array.from({length: 12}, (_, i) => ({ ...settled, id: 'old-' + i, engineeringTaskId: undefined, command: 'old command ' + i, endedAt: 1100+i }))];
		messages = [{ ...records.find(m => m.id === 'commands'), entryId: 'source' }]; send();
		await panel.locator('.task-command-history summary').waitFor();
		assert.equal(await panel.locator('.task-command-list li:visible').count(), 1);
		await panel.locator('.task-command-history summary').click();
		await panel.locator('.task-command-list button').click();
		assert.equal((await page.evaluate(() => window.taskJumps)).at(-1).toolCallId, 'cmd-0');
		assert.equal(await panel.locator('.task-section').count(), 2);
		await panel.getByText(/node-1/).waitFor();
		assert.equal(await panel.locator('.task-command-list li').count(), 2);
		assert.equal(await panel.locator('.task-history-heading, .task-execution').count(), 0);
		engineeringTodo = null;
		backgroundCommands = [settled, { ...settled, state: 'foreground' }];
		messages = records; send();
		await panel.locator('.task-section').first().waitFor({ state: 'detached' });
		await panel.getByText(lang === "zh" ? "暂无任务" : "No tasks to show", { exact: true }).waitFor();
		assert.equal(await panel.locator('.task-section').count(), 0);
		assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('PASS task sidebar only shows Todo and background tasks across shells and widths');
} finally { await browser?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true }); }
