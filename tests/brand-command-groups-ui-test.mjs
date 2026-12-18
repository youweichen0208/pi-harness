import { openPanelShortcut } from "./lib/workbench-navigation.mjs";
/** Design 14: real app with a deterministic, model-free command transcript. */
import assert from 'node:assert/strict';
import { profileEnv } from "./lib/pi-profile.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { projectedPi } from "./lib/pi-snapshot-browser.mjs";
import { captureClipboard, expandWork, jumpToTool, openTool } from "./lib/chat-actions.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";
const root = mkdtempSync(join(tmpdir(), 'pi-design14-'));
const cwd = join(root, 'workspace'); mkdirSync(cwd);
writeFileSync(join(cwd, 'README.md'), '# Design review\n\n## Overview\n\nA local test document.\n');
const time = Date.now();
const calls = Array.from({ length: 10 }, (_, i) => ({ type: 'toolCall', id: `cmd-${i}`, name: 'bash', argumentsText: JSON.stringify({ command: i === 9 ? "python3 - <<'PY'\nprint('ready')\nPY" : `cd '${cwd}' && git show /Users/alice/projects/demo/src/file-${i}.ts` }) }));
let messages = [{ id: 'user', role: 'user', timestamp: time, content: [{ type: 'text', text: '核对项目最近的改动与命令结果。' }] }, ...calls.flatMap((call, i) => [
	{ id: `a-${i}`, role: 'assistant', timestamp: time + i * 10, content: [call] },
	{ id: `r-${i}`, role: 'toolResult', toolCallId: call.id, toolName: 'bash', isError: i === 8, details: { exitCode: i === 8 ? 128 : 0, ...(i === 7 ? { fullOutputPath: '/tmp/fixture.log' } : {}) }, ...(i === 7 ? { toolOutputUrl: '/api/tool-output?clientId=test&conversationId=test&toolCallId=cmd-7' } : {}), content: [{ type: 'text', text: i === 8 ? 'fatal: invalid revision\nCommand exited with code 128\n' : Array.from({ length: 12 }, (_, line) => `output ${line + 1}`).join('\n') + '\n' }] },
])];
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(join(root, 'data')) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage(); page.setDefaultTimeout(10000);
	const errors = []; page.on('pageerror', error => errors.push(error.message));
	let socket, snapshot;
	let forceRunning = false;
	const submitted = [];
	await page.routeWebSocket('**/ws', route => {
		socket = route; const upstream = route.connectToServer();
		let seeded = false;
		route.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (['prompt', 'abort', 'clear_queue'].includes(message.type)) {
				submitted.push(message);
				if (message.type === 'prompt') route.send(JSON.stringify({ type: 'prompt_result', requestId: message.requestId, conversationId: snapshot.state.conversationId, ok: true }));
				return;
			}
			upstream.send(wire);
		});
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') {
				// Seed once per connection. Later server snapshots (like deltas)
				// describe the empty chat, not the transcript and tasks advanced below.
				if (seeded) return;
				seeded = true;
				Object.assign(message.state, { messages, ...projectedPi(message.state), isStreaming: forceRunning });
				if (forceRunning) message.state.queue = { steering: ["skill:server-ops"], followUp: ["pending message"] };
				snapshot = structuredClone(message);
			}
			if (message.type !== 'snapshot_delta') route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${server.port}`);
	const clipboard = await captureClipboard(page);
	const group = page.locator('.execution-summary');
	await group.waitFor();
	assert.equal(await group.innerText(), "Ran commands");
	assert.equal(await page.locator('.execution-tool[data-tool-state=failed]').count(), 1);
	const failure = page.locator('[data-tool-call-id="cmd-8"].execution-tool');
	assert.equal(await failure.count(), 1);
	assert.match(await failure.innerText(), /fatal: invalid revision/);
	assert.equal(await failure.locator('.execution-exit').innerText(), 'exit 128');
	assert.equal(await page.locator('.execution-tool').count(), 2, "only the failure and lone final action start visible");
	await expandWork(page);
	assert.equal(await page.locator('.execution-tool').count(), 10);
	assert.match(await page.locator('.execution-command').first().innerText(), /git show .*file-0.ts/);
	assert.match(await page.locator('.execution-command').first().evaluate(el => getComputedStyle(el).fontFamily), /JetBrains Mono/);
	const last = await openTool(page, "cmd-9");
	assert.equal(await last.locator('.bash-output-line').count(), 8);
	assert.equal((await last.locator('.execution-input code').allTextContents()).join("\n"), JSON.parse(calls[9].argumentsText).command);
	await last.locator('.bash-output-gap-button').click();
	assert.equal(await last.locator('.bash-output-line').count(), 12);
	await last.getByRole('button', { name: '复制命令', exact: true }).click();
	assert.equal(await clipboard(), JSON.parse(calls[9].argumentsText).command);
	assert.equal(await last.getByRole('button', { name: '下载完整输出', exact: true }).count(), 1);
	const truncated = await openTool(page, "cmd-7");
	assert.equal(await truncated.getByRole('button', { name: '下载完整输出', exact: true }).count(), 1);
	await group.click();
	assert.equal(await page.locator('.execution-tool').count(), 2);
	const target = await jumpToTool(page, "a-0", "cmd-0");
	await target.locator('.execution-output pre').waitFor();
	assert.equal(await page.locator('.execution-tool').count(), 10);
	await openTaskPanel(page, "zh");
	const panel = page.locator(".activity-panel:visible");
	await panel.getByText("暂无任务", { exact: true }).waitFor();
	const colors = await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return ['--green', '--red', '--yellow-fg', '--accent'].map(key => s.getPropertyValue(key).trim()); });
	assert.deepEqual(colors, ['#12a453', '#dc4848', '#8a5a00', '#008ac4']);
	await openPanelShortcut(page, "files");
	await page.mouse.move(0, 0);
	await page.waitForTimeout(1800);
	assert.equal(await page.locator('.bash-group-location').count(), 0);
	await page.evaluate(() => document.documentElement.dataset.appearance = 'dark');
	await page.waitForTimeout(350);
	const sendButton = page.locator('.input-tools .composer-action.send').first();
	assert(await sendButton.isDisabled());
	assert.notEqual(await sendButton.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(47, 122, 174)');
	for (const width of [900, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await page.waitForTimeout(350);
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `overflow at ${width}`);
		assert(await page.locator('.input-tools .composer-action.send').first().isVisible());
	}
	// A result replaces the live status, retaining measured duration for display.
	await page.setViewportSize({ width: 1440, height: 1000 });
	snapshot.state.messages.at(-1).durationMs = 321;
	socket.send(JSON.stringify({ type: 'tool_status', conversationId: snapshot.state.conversationId, toolCallId: 'cmd-9', toolName: 'bash', isError: false, durationMs: 321, running: false }));
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await last.locator('.execution-time', { hasText: '321ms' }).waitFor();
	if (await group.getAttribute("aria-expanded") === "true") await group.click();
	await page.keyboard.press('ControlOrMeta+f');
	await page.locator('.search-input').fill('file-4.ts');
	await page.locator('[data-tool-call-id="cmd-4"] .execution-details').waitFor();
	await page.keyboard.press('Escape');
	snapshot.state.isStreaming = true;
	snapshot.state.streamingMessage = { id: 'a-live', role: 'assistant', content: [{ type: 'toolCall', id: 'live-call', name: 'bash', argumentsText: '{"command":"sleep 1"}' }] };
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	socket.send(JSON.stringify({ type: 'tool_status', conversationId: snapshot.state.conversationId, toolCallId: "live-call", toolName: "bash", isError: false, running: true }));
	await page.locator('[data-tool-call-id="live-call"][data-tool-state="running"]').waitFor({ state: "attached" });
	assert.equal(await page.locator('.execution-tool[data-tool-state=running]').count(), 1);
	// An interrupted call cannot become the running command on the next turn.
	socket.send(JSON.stringify({ type: 'tool_status', conversationId: snapshot.state.conversationId, toolCallId: "live-call", toolName: "bash", isError: true, running: false }));
	snapshot.state.messages.push(snapshot.state.streamingMessage, { id: 'user-next', role: 'user', content: [{ type: 'text', text: 'Next task' }] });
	snapshot.state.streamingMessage = null;
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await page.locator('[data-tool-call-id="live-call"][data-tool-state="running"]').waitFor({ state: 'detached' });
	assert.equal(await page.locator('.execution-tool[data-tool-state=running]').count(), 0);
	await page.setViewportSize({ width: 1440, height: 1000 });
	// Completed tools remain part of a running turn until the model settles.
	const reads = ['progress.json', 'ARCHITECTURE.md'].map((name, i) => ({ type: 'toolCall', id: `read-${i}`, name: 'bash', argumentsText: JSON.stringify({ command: `git show feat/hermes-design-package:docs/architecture/decisions/${name} 2>/dev/null` }) }));
	snapshot.state.messages = [{ id: 'u-reads', role: 'user', timestamp: Date.now() - 26000, content: [{ type: 'text', text: 'Read project decisions' }] }, ...reads.flatMap((call, i) => [
		{ id: `a-read-${i}`, role: 'assistant', content: [call] },
		{ id: `r-read-${i}`, role: 'toolResult', toolCallId: call.id, toolName: 'bash', content: [{ type: 'text', text: 'result' }] },
	])];
	snapshot.state.streamingMessage = null;
	snapshot.state.isStreaming = true;
	snapshot.state.activity.todos = [{ phase: "检查", text: "检查文档", status: "in_progress" }];
	snapshot.state.stats = { ...snapshot.state.stats, tokens: { input: 6, cacheRead: 94, cacheWrite: 0, output: 10 }, contextUsage: { tokens: 600, contextWindow: 10000, percent: 6 } };
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await panel.locator('[data-step=in_progress]').filter({ hasText: "检查文档" }).waitFor();
	assert(await page.locator(".right-files-pane [role=tree]").isHidden());
	const continuing = page.locator('.execution[data-continuing=true]');
	await continuing.locator('[data-tool-call-id="read-0"]').waitFor();
	assert.equal(await continuing.locator('.execution-tool[data-tool-state=success]').count(), 2);
	assert.equal(await continuing.locator('.execution-summary').count(), 0, "the running turn stays inline");
	const read = await openTool(page, "read-0");
	assert.equal(await read.locator('.execution-input code').textContent(), JSON.parse(reads[0].argumentsText).command);
	await read.getByRole('button', { name: '复制命令', exact: true }).click();
	assert.equal(await clipboard(), JSON.parse(reads[0].argumentsText).command);
	await page.locator('.usage-trigger').click();
	await page.locator('.usage-popover').waitFor();
	assert.match(await page.locator('.usage-popover').innerText(), /94%/);
	await page.keyboard.press('Escape');

	const promptField = page.locator('.inputbox textarea').first();
	const composerFrame = () => page.locator('.inputbox').evaluate(el => {
		const { borderColor, boxShadow, outlineStyle } = getComputedStyle(el);
		return { borderColor, boxShadow, outlineStyle };
	});
	await page.evaluate(() => document.activeElement?.blur());
	const restingFrame = await composerFrame();
	await promptField.focus();
	assert.deepEqual(await composerFrame(), restingFrame, 'focus keeps the same border without an extra outline or glow');
	assert.equal(await promptField.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	for (const width of [900, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await page.waitForTimeout(200);
		// 29a: the row truncates with an ellipsis rather than overflowing the column.
		const leaf = page.locator('[data-tool-call-id="read-1"] .execution-command');
		assert.equal(await leaf.evaluate(el => getComputedStyle(el).textOverflow), 'ellipsis');
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	}
	await page.setViewportSize({ width: 1440, height: 1000 });
	snapshot.state.isStreaming = false;
	snapshot.state.activity.todos[0].status = "completed";
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await panel.locator("[data-step=completed]").filter({ hasText: "检查文档" }).waitFor();
	assert.equal(await page.locator('.execution-summary').innerText(), 'Ran commands', "no invented duration");
	// A tool error does not mutate the independent native todo status.
	snapshot.state.messages.push({ id: 'a-plan-error', role: 'assistant', content: [{ type: 'toolCall', id: 'bad-plan', name: 'todo', argumentsText: '{"action":"update","status":"completed"}' }] }, { id: 'r-plan-error', role: 'toolResult', toolName: 'todo', toolCallId: 'bad-plan', isError: true, content: [{ type: 'text', text: 'Validation failed for tool "plan": steps is required' }] });
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await panel.locator("[data-step=completed]").filter({ hasText: "检查文档" }).waitFor();

	// The queue contains the authored Pi draft.
	snapshot.state.queue = { steering: ['/skill:digitalocean-server-ops'], followUp: ['普通待发问题'] };
	snapshot.state.isStreaming = true;
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await page.locator('.queue-toggle').click();
	assert.equal(await page.locator('.queued-msg').count(), 0);
	assert.equal(await page.locator('.status-queue').count(), 0);
	assert.equal(await page.locator('.queued-text').first().innerText(), 'skill:digitalocean-server-ops');
	assert.equal(await page.locator('.queued-text').last().innerText(), '普通待发问题');
	for (const width of [1440, 900, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await page.waitForTimeout(350);
		const clearQueue = page.locator('.clear-queue:visible');
		assert.equal(await clearQueue.count(), 1);
		const clearBox = await clearQueue.boundingBox();
		assert(clearBox.x >= 0 && clearBox.x + clearBox.width <= width && clearBox.y + clearBox.height <= 900, `clearQueue outside viewport at ${width}`);
		assert(await clearQueue.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1), `clearQueue label clipped at ${width}`);
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
		assert(await page.locator('.input-tools .composer-action.stop').isVisible());
	}
	// Selected delivery, alternate delivery, draft clearing and stopping use native commands.
	await page.setViewportSize({ width: 1440, height: 1000 });
	const input = page.locator('.inputbox textarea');
	await input.fill('first steer'); await input.press('Enter');
	await page.waitForFunction(() => document.querySelector('.inputbox textarea').value === '');
	assert.equal(submitted.at(-1).queue, false);
	assert.equal(await page.locator('.pending-echo').count(), 0);
	await input.fill('alternate follow'); await input.press('Alt+Enter');
	await page.waitForFunction(() => document.querySelector('.inputbox textarea').value === '');
	assert.equal(submitted.at(-1).queue, true);
	assert.equal(await page.locator('.delivery-control').count(), 0);
	await input.fill('draft'); const beforeEscape = submitted.length;
	await input.press('Escape'); assert.equal(await input.inputValue(), ''); assert.equal(submitted.length, beforeEscape);
	await input.press('Escape'); await page.waitForTimeout(100); assert.equal(submitted.at(-1).type, 'abort');
	// 3a: Stop is the labelled primary action while running; Send hides until there is input.
	assert.match(await page.locator('.composer-action.stop').getAttribute('aria-label'), /停止/);
	assert.equal(await page.locator('.composer-action.send').isVisible(), false);
	assert.equal(await page.locator('.messages .waiting-indicator').count(), 1);
	snapshot.state.isStreaming = false; snapshot.state.queue = { steering: [], followUp: [] };
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await page.locator('.composer-action.stop').waitFor({ state: 'detached' });
	assert.equal(await page.locator('.delivery-control').count(), 0);
	snapshot.state.isStreaming = true; snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await page.locator('.composer-action.stop').waitFor();
	snapshot.state.queue = { steering: [], followUp: ['one pending message'] };
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await page.locator('.queue-single').waitFor();
	const beforeUp = submitted.length;
	await input.press('ArrowUp');
	assert.equal(submitted.length, beforeUp, "history navigation leaves the native queue alone");
	await page.locator('.clear-queue').click();
	await page.waitForFunction(() => document.querySelector('.queue-single'));
	assert.equal(submitted.at(-1).type, 'clear_queue');
	assert.equal(submitted.at(-1).conversationId, snapshot.state.conversationId);
	await input.fill('line one'); await input.press('Shift+Enter');
	assert.equal(await input.inputValue(), 'line one');
	await input.press('Control+Enter');
	assert.equal(await input.inputValue(), 'line one\n');
	// Light diff rows and their markers follow the supplied palette.
	snapshot.state.messages.push({ id: 'write-demo', role: 'assistant', content: [{ type: 'toolCall', id: 'write-demo-call', name: 'write', argumentsText: JSON.stringify({ path: 'demo.ts', content: 'const value = 1;' }) }] }, { id: 'write-demo-result', role: 'toolResult', toolCallId: 'write-demo-call', toolName: 'write', details: { path: 'demo.ts', diff: '+1 const value = 1;', firstChangedLine: 1 }, content: [{ type: 'text', text: 'Successfully wrote file' }] });
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await page.locator('[data-tool-call-id="write-demo-call"]').waitFor();
	await openTool(page, "write-demo-call");
	await page.keyboard.press('ControlOrMeta+d');
	// The transcript and Changes panel each render the same edit.
	for (const surface of ['.execution-file', '.changes-panel']) {
		const line = page.locator(surface).locator('.changes-line.add');
		await line.waitFor();
		assert.equal(await line.locator('.changes-line-number').textContent(), '1');
		assert.equal(await line.locator('code').textContent(), 'const value = 1;');
		assert(await line.evaluate(el => getComputedStyle(el).borderLeftColor !== 'rgba(0, 0, 0, 0)'));
	}
	await page.keyboard.press('ControlOrMeta+d');
	await page.locator('.changes-panel').waitFor({state:'detached'});
	// English has longer control labels; verify the same narrow layout.
	await page.evaluate(() => localStorage.setItem('pi-harness:lang', 'en'));
	forceRunning = true;
	await page.reload(); await page.locator('.inputbox textarea').waitFor();
	snapshot.state.isStreaming = true; snapshot.state.queue = { steering: ['skill:server-ops'], followUp: ['pending message'] };
	snapshot.state.rev += 1; socket.send(JSON.stringify(snapshot));
	await page.locator('.queue-toggle').waitFor();
	await page.locator('.inputbox textarea').fill('A running draft');
	for (const width of [900, 390]) {
		await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(350);
		const box = await page.locator('.inputbox').boundingBox();
		assert.equal(await page.locator('.chat-composer .composer-action').count(), 2);
		assert(await page.locator('.composer-action.send').isEnabled());
		const button = await page.locator('.composer-action.stop').boundingBox();
		assert(button.x >= box.x && button.x + button.width <= box.x + box.width + 1, `English stop control overflow at ${width}`);
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	}
	assert.deepEqual(errors, []);
	console.log('Design 14 browser checks passed: grouping, failure, output, copy, download, jump, timing, themes and mobile.');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
}
