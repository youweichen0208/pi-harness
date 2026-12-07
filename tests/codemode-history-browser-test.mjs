/** Persisted native session + real snapshot/tree routes. No prompts or model calls. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubHostEnv } from './lib/test-env.mjs';
scrubHostEnv();
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
const root = mkdtempSync(join(tmpdir(), 'pi-codemode-history-'));
const cwd = join(root, 'work'), agent = join(root, 'agent');
mkdirSync(cwd); mkdirSync(agent); mkdirSync(join(root, 'data'));
writeFileSync(join(root, 'data', 'project-workspaces.json'), JSON.stringify({ revision: 1, workspaces: [{ id: 'fixture', name: 'History workspace', paths: [cwd] }] }));
writeFileSync(join(agent, 'models.json'), JSON.stringify({ providers: { fixture: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'unused', models: [{ id: 'fixture', name: 'Fixture', contextWindow: 64000, maxTokens: 1024, input: ['text'] }] } } }));
writeFileSync(join(agent, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture' }));
process.env.PI_CODING_AGENT_DIR = agent;
const { SessionManager } = await import('@earendil-works/pi-coding-agent');
const manager = SessionManager.create(cwd);
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGOYUHDgPwgzwBgAX7QK/QPmt8EAAAAASUVORK5CYII=';
const user = manager.appendMessage({ role: 'user', content: 'Inspect project', timestamp: 1 });
manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'history-cm', name: 'codemode', arguments: { code: 'text("original script")' } }], api: 'openai-completions', provider: 'fixture', model: 'fixture', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'toolUse', timestamp: 2 });
const resultId = manager.appendMessage({ role: 'toolResult', toolCallId: 'history-cm', toolName: 'codemode', isError: false, content: [{ type: 'text', text: 'Original output retained' }, { type: 'image', data: png, mimeType: 'image/png' }], details: { calls: [{ id: 'history-cm/read', name: 'read', args: '{"path":"a.ts"}', status: 'ok', durationMs: 10 }] }, timestamp: 3 });
const compact = manager.appendCompaction('Entire task summarized', null, 10000);
manager.appendSessionInfo('Image history fixture');
const other = SessionManager.create(cwd);
other.appendMessage({role:'user',content:'Other session fixture',timestamp:Date.now()});
other.appendMessage({role:'assistant',content:[{type:'text',text:'Other history'}],api:'openai-completions',provider:'fixture',model:'fixture',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop',timestamp:Date.now()});
// Native continueRecent sorts by file mtime; fast CI writes can otherwise tie.
utimesSync(manager.getSessionFile(), new Date(0), new Date(0));
let harness, browser, upstream, state;
const wire = [], outgoing = [], errors = [];
async function wait(predicate) {
	for (let i = 0; i < 500; i++) { const value = predicate(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); }
	throw new Error('Timeout: ' + predicate);
}
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, PI_CODING_AGENT_DIR: agent, PI_WEB_DATA_DIR: join(root, 'data') } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
	await page.addInitScript(() => localStorage.setItem('pi-harness:lang', 'en'));
	page.on('pageerror', error => errors.push(error.message));
	await page.routeWebSocket('**/ws', route => {
		upstream = route.connectToServer();
		route.onMessage(raw => { outgoing.push(JSON.parse(String(raw))); upstream.send(raw); });
		upstream.onMessage(raw => {
			const message = JSON.parse(String(raw)); wire.push(message);
			if (message.type === 'snapshot') state = message.state;
			if (message.type === 'snapshot_delta' && state) state = { ...state, ...message.state, messages: [...state.messages, ...message.appended] };
			route.send(raw);

		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await wait(() => state?.sessionFile === other.getSessionFile());
	const history = page.locator('.session-item').filter({ hasText: 'Image history fixture' });
	await history.click();
	// Playwright's click completion does not wait for the WebSocket route callback.
	await wait(() => outgoing.some(message => message.type === 'switch_session' && message.path === manager.getSessionFile()));
	await wait(() => state?.sessionFile === manager.getSessionFile() && state.codemode?.history.some(message => message.toolCallId === 'history-cm'));
	assert(!state.messages.some(message => message.role === 'user'));
	assert(!JSON.stringify(state.codemode).includes('Original output retained'));
	await page.keyboard.press('ControlOrMeta+Shift+t');
	const tree = page.locator('.session-tree-panel');
	await tree.locator('select').selectOption('all');
	const resultNode = tree.locator(`[data-entry-id="${resultId}"]`);
	await resultNode.waitFor();
	await wait(() => !state.tree?.verifying);
	const leafBeforeRead = state.tree.leafId;
	await resultNode.locator('.tree-node-preview').click();
	const dialog = page.locator('.tree-content-dialog');
	await dialog.waitFor();
	assert.match(await dialog.innerText(), /Original output retained/);
	assert.equal(state.tree.leafId, leafBeforeRead, 'reading history must not navigate');
	assert(!outgoing.some(message => ['prompt', 'tree_navigate'].includes(message.type)));
	await page.setViewportSize({ width: 900, height: 800 });
	assert(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
	await dialog.getByRole('button', { name: 'Close', exact: true }).click();
	await page.setViewportSize({ width: 1400, height: 950 });
	// Use the current real tree navigation to recover the pre-compaction transcript.
	async function navigate(entryId) {
		await tree.locator(`[data-entry-id="${entryId}"]`).getByRole('button', { name: 'Switch here', exact: true }).click();
		await page.getByRole('dialog', { name: 'Switch here', exact: true }).getByRole('button', { name: 'Switch here', exact: true }).click();
		await wait(() => state.tree?.leafId === entryId && !state.tree?.verifying);
	}
	await navigate(resultId);
	await tree.getByRole('button', { name: 'Close', exact: true }).click();
	const card = page.locator('.codemode-card[data-tool-call-id="history-cm"]');
	await card.waitFor();
	await card.locator('.codemode-head[aria-expanded="false"]').click();
	await card.getByRole('tab', { name: 'Script', exact: true }).click();
	assert.match(await card.innerText(), /original script/);
	await card.getByRole('tab', { name: 'Output', exact: true }).click();
	assert.match(await card.innerText(), /Original output retained/);
	await page.waitForFunction(() => document.querySelector('.codemode-images img')?.naturalWidth === 2);
	state = undefined;
	await page.reload();
	await wait(() => state?.sessionFile === manager.getSessionFile());
	await page.keyboard.press('ControlOrMeta+Shift+t');
	await tree.locator('select').selectOption('all');
	await tree.locator(`[data-entry-id="${resultId}"]`).waitFor();
	await wait(() => !state.tree?.verifying);
	await navigate(resultId);
	await tree.getByRole('button', { name: 'Close', exact: true }).click();
	await page.waitForFunction(() => document.querySelector('.codemode-images img')?.naturalWidth === 2);
	await page.keyboard.press('ControlOrMeta+Shift+t');
	await navigate(compact);
	await card.waitFor({ state: 'detached' });
	// Preserve the old stale branch contract in addition to the real UI path.
	upstream.send(JSON.stringify({ type: 'tree_navigate', conversationId: state.conversationId, reqId: 'away', targetId: user, summary: 'none' }));
	await wait(() => wire.some(message => message.reqId === 'away' && message.status === 'ok'));
	upstream.send(JSON.stringify({ type: 'tree_content', conversationId: state.conversationId, reqId: 'stale', entryId: resultId, codemodeToolCallId: 'history-cm' }));
	assert.equal((await wait(() => wire.find(message => message.reqId === 'stale'))).status, 'error');
	assert(!outgoing.some(message => message.type === 'prompt'));
	assert.deepEqual(errors, []);
	console.log('PASS native compaction snapshots, metadata bounds, read-only tree content, image card, reload and branch isolation (zero model calls)');
} catch (error) { if (browser) console.error(await browser.contexts()[0].pages()[0].locator('body').innerText()); console.error({file:manager.getSessionFile(),state:state?.sessionFile,wire:wire.filter(m=>m.type==='sessions')}); throw error; } finally { await browser?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true }); }
