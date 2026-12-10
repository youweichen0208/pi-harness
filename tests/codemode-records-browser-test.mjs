import { openTaskPanel } from "./lib/open-task-panel.mjs";
/** Mock wire messages, real UI; no external model calls. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
import { deriveTaskProgress } from '../dist/server/task-progress.js';
const root = mkdtempSync(join(tmpdir(), 'pi-cm-records-'));
const user = { id: 'u', role: 'user', content: [{ type: 'text', text: 'Inspect the project' }] };
const readMessages = [
	{ id: 'read-call', role: 'assistant', content: [{ type: 'toolCall', name: 'read', id: 'read', argumentsText: '{"path":"codemode.md"}' }] },
	{ id: 'read-result', role: 'toolResult', toolName: 'read', toolCallId: 'read', content: [{ type: 'text', text: 'Example' }] },
];
const assistant = { id: 'a', role: 'assistant', content: [{ type: 'toolCall', name: 'codemode', id: 'cm', argumentsText: JSON.stringify({ code: 'await Promise.all([tools.read({path:"a"}), tools.read({path:"b"})]);' }) }] };
const calls = count => Array.from({ length: count }, (_, i) => ({ id: 'cm/?', name: i % 2 ? 'models.classify' : 'read', args: `{"path":"file-${i}.ts"}`, status: 'running' }));
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_CODING_AGENT_DIR: join(root, 'agent'), PI_WEB_DATA_DIR: join(root, 'data') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	mkdirSync('tests/scratch', { recursive: true });
	for (const [platform, width, lang] of [['web', 1400, 'zh'], ['darwin', 900, 'zh'], ['win32', 900, 'en']]) {
		const page = await browser.newPage({ viewport: { width, height: 950 }, reducedMotion: 'reduce' });
		page.setDefaultTimeout(6000);
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		page.on('console', message => { if (message.type() === 'error' && /same key|unique.*key/i.test(message.text())) errors.push(message.text()); });
		let socket, base, revision = 0, sequence = 0, messages = [user, ...readMessages, assistant], streaming = true;
		const send = () => {
			const task = deriveTaskProgress(base.conversationId, messages, null, streaming);
			socket.send(JSON.stringify({ type: 'snapshot', state: { ...base, rev: ++revision, messages, streamingMessage: null, isStreaming: streaming, piConfigured: true, taskProgress: task } }));
		};
		const delta = data => socket.send(JSON.stringify({ type: 'tool_delta', conversationId: base.conversationId, seq: ++sequence, toolCallId: 'cm', toolName: 'codemode', delta: '', codemode: { calls: data, totalCalls: data.length } }));
		await page.routeWebSocket('**/ws', route => {
			socket = route; const upstream = route.connectToServer(); route.onMessage(raw => upstream.send(raw));
			upstream.onMessage(raw => { const message = JSON.parse(String(raw)); if (message.type === 'snapshot') { base = message.state; revision = Math.max(revision, base.rev); send(); } else if (message.type !== 'snapshot_delta') route.send(raw); });
		});
		await page.addInitScript(({ platform, lang }) => { if (platform !== 'web') window.electronAPI = { platform, windowAction() {}, onWindowState() { return () => {}; } }; localStorage.setItem('pi-left-collapsed', 'true'); localStorage.setItem('pi-harness:lang', lang); }, { platform, lang });
		await page.goto(`http://127.0.0.1:${harness.port}`);
		await openTaskPanel(page, lang);
		const sidebar = page.locator('.task-progress:visible');
		const chatCard = page.locator('.codemode-card[data-tool-call-id="cm"]');
		await chatCard.waitFor({ state: 'attached' });
		const header = chatCard.locator('.codemode-head');
		const iconX = async locator => locator.evaluate(el => el.getBoundingClientRect().x);
		assert.equal(await iconX(header.locator('svg')), await iconX(page.locator('.toolcall-read-icon svg').first()), 'Codemode and read icons align');
		assert.equal(await chatCard.evaluate(el => getComputedStyle(el).borderLeftWidth), '0px');
		const initial = await header.getAttribute('aria-expanded');
		await header.focus();
		await header.press('Enter');
		assert.notEqual(await header.getAttribute('aria-expanded'), initial);
		await header.press('Space');
		assert.equal(await header.getAttribute('aria-expanded'), initial);
		delta(calls(12));
		assert.equal(await sidebar.locator('.task-section').count(), 0);
		messages = [user, ...readMessages, assistant, { id: 'r', role: 'toolResult', toolName: 'codemode', toolCallId: 'cm', durationMs: 100, content: [], codemode: { calls: [...calls(12), { id: "nested-shell", name: "bash", args: JSON.stringify({ command: "echo checked", description: "Verify the file" }), status: "ok", durationMs: 100 }], totalCalls: 13 } }];
		streaming = false; send();
		await page.locator('.codemode-card[data-tool-call-id="cm"][data-tool-state="success"]').waitFor({ state: 'attached' });
		assert.equal((await header.innerText()).trim(), 'codemode');
		if (await header.getAttribute('aria-expanded') === 'false') await header.press('Enter');
		const nested = chatCard.locator('.codemode-bash');
		assert.equal((await nested.locator('summary').innerText()).trim().includes('Verify the file'), true);
		await nested.locator('summary').press('Enter');
		assert.equal(await nested.locator('pre').innerText(), 'echo checked');
		assert.equal(await sidebar.locator('.task-section').count(), 0);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('PASS live and historical Codemode stays in chat across Web/macOS/Windows shells');
} finally { await browser?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true }); }
