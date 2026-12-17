import { openWorkbenchView, seedWorkspaceCatalog } from "./lib/workbench-navigation.mjs";
import { seedHistory } from "./lib/omp-history-fixture.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { installPtyProbe, probeCommand, probeOutput } from "./lib/terminal-probe.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';

// macOS uses an isolated zsh startup file so a missing prompt is deterministic.
if (process.platform !== 'darwin') { console.log('SKIP macOS terminal startup fixture'); process.exit(0); }
const fresh = process.argv.includes('--fresh');
const owner = "terminal-startup-ui";
const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-terminal-startup-')));
let server, browser;
try {
	const cwd = join(root, "project");
	mkdirSync(cwd);
	installPtyProbe(cwd);
	writeFileSync(join(root, '.zshrc'), "PS1='PI_TERMINAL_READY> '\n");
	const { env, chats } = seedHistory(root, owner, (fresh ? [] : ["A", "B"]).map(key => ({
		cwd, title: "TERMINAL_HISTORY_" + key,
		messages: [{ role: "user", content: "TERMINAL_HISTORY_" + key, timestamp: Date.now() }],
	})), cwd);
	seedWorkspaceCatalog(env.PI_WEB_DATA_DIR, [cwd]);
	server = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: cwd, SHELL: "/bin/zsh", ZDOTDIR: root } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	page.setDefaultTimeout(16000);
	await page.addInitScript(id => sessionStorage.setItem("pi-web-client-id", id), owner);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	const events = [];
	const creates = [];
	let outputStarted = false, pendingResize, lastResize;
	let activeConversationId, workspaceId;
	let socket;
	await page.routeWebSocket('**/ws', route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(wire => {
			const message = JSON.parse(wire.toString());
			if (message.terminalId === "wide-replay-fixture") {
				if (message.type === "terminal_replay") route.send(JSON.stringify({
					type: "terminal_output", workspaceId, terminalId: message.terminalId,
					reset: true, data: "\x1b[2J\x1b[1;100HREPLAY_POSITION",
				}));
				return;
			}
			if (message.type.startsWith('terminal_')) events.push(`${message.type}:${message.workspaceId}`);
			if (message.type === 'terminal_create') creates.push(message);
			if (message.type === 'terminal_resize') {
				lastResize = message;
				// A fast shell may draw its first prompt before any resize reaches the PTY.
				if (!outputStarted) {
					pendingResize = wire;
					return;
				}
			}
			upstream.send(wire);
		});
		upstream.onMessage(wire => {
			const message = JSON.parse(wire.toString());
			if (message.type === 'snapshot' || message.type === 'snapshot_delta') {
				activeConversationId = message.state.conversationId;
				workspaceId = message.state.workspaceId;
			}
			if (message.type === 'terminal_output') events.push(`output:${message.data.length}`);
			if (message.type === 'conversations') events.push(`active:${message.activeId}`);
			route.send(JSON.stringify(message));
			if (!outputStarted && message.type === 'terminal_output' && message.data) {
				outputStarted = true;
				if (pendingResize) upstream.send(pendingResize);
			}
		});
	});
	if (process.argv.includes('--missing-chunk')) await page.route('**/assets/TerminalPanel-*.js', route => route.fulfill({status:404,body:'Missing previous build asset'}));
	await page.goto(`http://127.0.0.1:${server.port}`);
	await page.locator('.conn-dot.ok').first().waitFor({state:'attached'});
	await page.locator('.project-item.active').waitFor();
	if (!fresh) {
		await page.locator('.session-item.active', { hasText: chats[0].title }).waitFor();
		assert.equal(activeConversationId, chats[0].id);
		await page.locator('.session-item', { hasText: chats[1].title }).click();
		await page.locator('.msg-user', { hasText: chats[1].title }).waitFor();
		assert.equal(activeConversationId, chats[1].id);
	}
	assert.equal(workspaceId, cwd, "the workspace is the canonical project directory");
	if (process.argv.includes('--missing-chunk')) await page.locator('.inputbox textarea').fill('Keep this unsent draft');
	await openWorkbenchView(page, "terminal");
	if (process.argv.includes('--missing-chunk')) {
		await page.locator('.terminal-load-error').waitFor({timeout:5000});
		assert(await page.locator('[data-nav-id=terminal]').isVisible(), 'application shell survives a missing terminal chunk');
		await page.getByRole('button',{name:'返回对话',exact:true}).click();
		assert.equal(await page.locator('.inputbox textarea').inputValue(), 'Keep this unsent draft');
		await openWorkbenchView(page, "terminal");
		await page.unroute('**/assets/TerminalPanel-*.js');
		await page.getByRole('button',{name:'刷新页面',exact:true}).click();
		await page.locator('.conn-dot.ok').first().waitFor({state:'attached'});
		await openWorkbenchView(page, "terminal");
		console.log('PASS missing terminal chunk preserves shell/draft and offers recovery');
	}
	await page.locator(".terminal-view").waitFor();
	if (!await page.locator(".term-tab").count()) await page.locator(".term-new-row").click();
	await page.locator('.term-xterm:not(.hidden) .xterm').waitFor({ timeout: 5000 }).catch(error => { throw new Error(`Terminal view failed to mount: ${errors.join('; ') || error.message}`); });
	assert.deepEqual(errors, [], 'opening Terminal must not crash the application');
	try {
		await page.waitForFunction(() => document.querySelector('.term-xterm:not(.hidden)')?.textContent.includes('PI_TERMINAL_READY'), undefined, { timeout: 5000 });
	} catch {
		console.log('Terminal events:', events.join(', '));
		await page.screenshot({ path: join(root, 'pi-terminal-startup.png') });
		throw new Error('Terminal remains blank: no startup prompt rendered');
	}
	assert.equal(creates.at(-1)?.workspaceId, cwd, 'new shell belongs to the selected project');
	assert.equal(creates.at(-1).cwd, cwd);
	const rows = page.locator('.term-xterm:not(.hidden) .xterm-rows > div');
	const firstRow = () => rows.first().evaluate(row => row.textContent.trim());
	assert.equal(await firstRow(), 'PI_TERMINAL_READY>', 'the first prompt must not be preceded by a wrapped zsh %');
	console.log('PASS selected project terminal starts at the visible panel width');
	await page.setViewportSize({ width: 1060, height: 900 });
	for (let i = 0; i < 50 && !(lastResize?.cols < creates.at(-1).cols); i++) await sleep(50);
	assert(lastResize?.cols < creates.at(-1).cols, 'the terminal must narrow before restoring history');
	assert.equal(creates.length, 1, 'the first shell starts exactly once');
	const previousSocket = socket;
	socket.close();
	for (let i = 0; i < 60 && socket === previousSocket; i++) await sleep(100);
	assert.notEqual(socket, previousSocket, 'websocket reconnected');
	await page.waitForFunction(() => document.querySelector('.term-xterm:not(.hidden)')?.textContent.includes('PI_TERMINAL_READY'), undefined, { timeout: 5000 });
	await page.locator('.term-xterm:not(.hidden) .xterm-helper-textarea').pressSequentially(probeCommand('RESTORED_TERMINAL'));
	await page.keyboard.press('Enter');
	await page.waitForFunction(text => document.querySelector('.term-xterm:not(.hidden)')?.textContent.includes(text), probeOutput('RESTORED_TERMINAL'), { timeout: 5000 });
	assert.equal(creates.length, 1, 'reconnecting must reuse the running shell');
	assert.match(await firstRow(), /^PI_TERMINAL_READY>/, 'narrow replay must not expose the previous zsh %');
	await page.locator('.term-xterm:not(.hidden) .xterm-helper-textarea').pressSequentially('printf sample');
	await page.keyboard.press('Enter');
	await rows.filter({ hasText: /^sample%\s*$/ }).waitFor();
	console.log('PASS narrow reconnect restores the prompt and retains the real partial-line marker');
	const current = creates.at(-1);
	socket.send(JSON.stringify({ type: "terminal_list", workspaceId, terminals: [
		{ id: current.terminalId, title: "Current", cwd, cols: current.cols, rows: current.rows, running: true, exitCode: null },
		{ id: "wide-replay-fixture", title: "Wide replay", cwd, cols: 120, rows: 40, running: true, exitCode: null },
	] }));
	await page.waitForFunction(() => [...document.querySelectorAll(".term-xterm.hidden .xterm-rows > div")].some(row => row.textContent.includes("REPLAY_POSITION")));
	const replay = await page.locator(".term-xterm.hidden .xterm-rows").evaluate(element => ({
		rows: element.children.length,
		firstRow: element.children[0].textContent,
	}));
	assert.equal(replay.rows, 40, "hidden terminal restores the recorded PTY height");
	assert(replay.firstRow.includes("REPLAY_POSITION"), "column 100 must remain on the first row instead of wrapping at column 80");
	console.log("PASS hidden terminal replays cursor-addressed output at the PTY dimensions");

} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
}
