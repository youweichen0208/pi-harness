import { stopFixtureServer } from "./lib/isolated-server.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
// Wiki chats keep the thinking level chosen in the main chat. Always-thinking
// models (Volc GLM) reject the default "off" with a 400.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from "./lib/test-env.mjs";
const port = 8984, mockPort = 9084, base = mkdtempSync(join(tmpdir(), 'wiki-thinking-'));
const cwd = join(base, 'workspace'), home = join(base, 'home'), data = join(base, 'data');
mkdirSync(cwd);
writeFileSync(join(cwd, 'note.md'), '# Note\n\nhello\n');
const modelsYml = JSON.stringify({ providers: { volc: { api: 'anthropic-messages', baseUrl: `http://127.0.0.1:${mockPort}`, apiKey: 'test-only', models: [{ id: 'glm', name: 'GLM test', reasoning: true, thinking: { mode: 'anthropic-adaptive', minLevel: 'low', maxLevel: 'high' }, input: ['text'], contextWindow: 32000, maxTokens: 16384 }] } } });
for (const dir of [join(home, '.omp', 'agent'), join(data, 'omp', 'profiles', 'wiki', '.omp', 'agent')]) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'models.yml'), modelsYml);
}
const thinking = [];
const mock = createServer(async (req, res) => {
	let body = '';
	for await (const chunk of req) body += chunk;
	const request = JSON.parse(body || '{}');
	thinking.push(request.thinking?.type ?? 'missing');
	if (request.thinking?.type !== 'enabled' && request.thinking?.type !== 'adaptive') {
		res.writeHead(400, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'thinking cannot be disabled for this model' } }));
		return;
	}
	res.writeHead(200, { 'content-type': 'text/event-stream' });
	const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
	event('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'glm', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
	event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
	event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Hello.' } });
	event('content_block_stop', { index: 0 });
	event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } });
	event('message_stop', {});
	res.end();
});
let server, browser;
try {
	assert.equal(await portUp(port), false);
	assert.equal(await portUp(mockPort), false);
	await new Promise(r => mock.listen(mockPort, '127.0.0.1', r));
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_TOKEN: '', PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data, PI_WEB_OMP_HOME: home }, stdio: 'ignore' });
	for (let i = 0; i < 100 && !await portUp(port); i++) await new Promise(r => setTimeout(r, 100));
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	await page.goto(`http://127.0.0.1:${port}`);
	// The native configuration supplies thinking; no manual UI is needed.
	await page.locator('.workspace-files-toggle').click();
	await page.locator('.file-name', { hasText: 'note.md' }).waitFor();
	await page.locator('.inputbar .chip-model', { hasText: 'GLM test' }).waitFor({ timeout: 30000 });
	await page.locator('.input-tools-left > .dropdown .chip').click();
	assert.equal(await page.locator('.dd-thinking-levels, .thinking-control').count(), 0);
	await page.keyboard.press('Escape');
	// ADR-0003: the Wiki chat runs in a detached window; the main window's
	// chosen thinking level travels in the window URL and is applied on boot.
	const popupPromise = page.context().waitForEvent('page');
	await openKnowledge(page, cwd, "note.md");
	const wiki = await popupPromise;
	wiki.setDefaultTimeout(20000);
	await wiki.locator('.wiki-prose .fp-rich-document').waitFor();
	await wiki.getByRole('button', { name: '问 pi-harness', exact: true }).click();
	await wiki.locator('.wiki-assistant .chip-model', { hasText: 'GLM test' }).waitFor({ timeout: 30000 });
	await wiki.locator('.wiki-assistant .inputbar textarea').fill('可以帮我读一下吗');
	await wiki.locator('.wiki-assistant .inputbar button.send').click();
	try {
		await wiki.locator('.wiki-assistant .messages', { hasText: 'Hello.' }).waitFor({ timeout: 20000 });
	} catch (err) {
		console.error('DIAG thinking:', thinking, 'text:', await wiki.locator('.wiki-assistant').innerText());
		throw err;
	}
	assert(thinking.some(t => t === 'enabled' || t === 'adaptive'), `the Wiki request preserves native thinking: ${JSON.stringify(thinking)}`);
	console.log('PASS Wiki preserves native adaptive thinking without manual controls');
} finally {
	await browser?.close();
	await new Promise(r => mock.close(r));
	await stopFixtureServer(server);
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
