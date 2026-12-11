// Codex-style command group display (bash-group-codex-style): a pure command
// group collapses to "[terminal icon] 运行了命令" and expands to a guide-lined
// list of "[terminal icon] command…" rows. Model-free, deterministic fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { contrastRatios } from './lib/contrast.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from './lib/test-env.mjs';
const port = 9417;
assert.equal(await portUp(port), false, `Port ${port} busy`);
const root = mkdtempSync(join(tmpdir(), 'pi-codex-bash-'));
const cwd = join(root, 'workspace'); mkdirSync(cwd);
writeFileSync(join(cwd, 'README.md'), '# Codex bash group review\n');
const time = Date.now();
const bash = (id, command) => ({ type: 'toolCall', id, name: 'bash', argumentsText: JSON.stringify({ command }) });
const result = (call, text = 'ok\n') => ({ id: `r-${call.id}`, role: 'toolResult', toolCallId: call.id, toolName: 'bash', isError: false, details: { exitCode: 0 }, content: [{ type: 'text', text }] });
const assistant = (id, ...content) => ({ id, role: 'assistant', timestamp: time, content });
const user = (id, text) => ({ id, role: 'user', timestamp: time, content: [{ type: 'text', text }] });
const pure = [bash('p0', `cd '${cwd}' && ls -la`), bash('p1', `cd '${cwd}' && git status`), bash('p2', 'rg -n todo src'), bash('p3', 'cat server/security-headers.ts; echo "=== token-auth ===" && cat server/token-auth.ts && cat tests/unit/token-auth.test.ts && rg -n "token-auth" server web tests docs && git log -3 --oneline -- server/token-auth.ts')];
const pureTranscript = () => [user('u-pure', '看看项目'), ...pure.flatMap(c => [assistant(`a-${c.id}`, c), result(c)])];
let server, browser;
const commandGeometry = page => page.evaluate(() => {
	const group = document.querySelector('.process-group.open');
	const head = group.querySelector('.process-group-head');
	const rows = group.querySelector('.process-group-rows');
	const row = group.querySelector('.bash-row.ok > .bash-row-head');
	const x = element => element.getBoundingClientRect().x;
	const css = element => getComputedStyle(element);
	return { parent: group.parentElement.className, groupX: x(group), titleX: x(head.querySelector('.process-group-summary')), gap: css(head).gap, icon: css(head.querySelector('.process-group-icon')).width, rowsX: x(rows), rowsMargin: css(rows).marginLeft, rowsPadding: css(rows).paddingLeft, border: css(rows).borderLeftWidth, rowX: x(row), rowPadding: css(row).paddingLeft };
});
const commandDotStyle = dot => dot.evaluate(el => {
	const style = getComputedStyle(el);
	return { color: style.backgroundColor, width: style.width, height: style.height, animation: style.animationName, transition: style.transitionDuration, opacity: style.opacity, label: el.getAttribute('aria-label') };
});
const attach = async (page) => {
	let socket, base, fixture = null;
	await page.routeWebSocket('**/ws', route => {
		socket = route; const upstream = route.connectToServer();
		route.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (['prompt', 'abort', 'recall_queue'].includes(message.type)) {
				if (message.type === 'prompt') route.send(JSON.stringify({ type: 'prompt_result', requestId: message.requestId, conversationId: base.state.conversationId, ok: true }));
				return;
			}
			upstream.send(wire);
		});
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === 'snapshot') {
				base = message;
				message.state.piConfigured = true;
				// Re-inject the fixture into every server snapshot so periodic real
				// snapshots cannot wipe the mocked transcript/streaming state.
				if (fixture) Object.assign(message.state, fixture);
			}
			if (message.type !== 'snapshot_delta') route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://localhost:${port}`);
	await page.locator('.inputbox textarea').first().waitFor();
	for (let i = 0; i < 100 && !base; i++) await sleep(100);
	assert(base, 'initial snapshot captured');
	const send = async (messages, extra = {}) => {
		fixture = { messages, isStreaming: false, streamingMessage: null, ...extra };
		const snap = structuredClone(base);
		Object.assign(snap.state, fixture);
		snap.state.rev += 1;
		socket.send(JSON.stringify(snap));
	};
	const toolStatus = status => socket.send(JSON.stringify({ type: 'tool_status', conversationId: base.state.conversationId, ...status }));
	return { send, toolStatus };
};
try {
	server = spawn(process.execPath, ['dist/server/index.js'], { env: { ...testEnv(), PORT: String(port), PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: join(root, 'data'), PI_CODING_AGENT_DIR: join(root, 'agent') }, stdio: ['ignore', 'pipe', 'pipe'] });
	let log = ''; server.stderr.on('data', d => log += d); server.stdout.on('data', d => log += d);
	for (let i = 0; i < 100 && !await portUp(port); i++) await sleep(100);
	assert(await portUp(port), log);
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage(); page.setDefaultTimeout(10000);
	const errors = []; page.on('pageerror', e => errors.push(e.message));
	const { send, toolStatus } = await attach(page);

	// A background command can outlive both its tool result and its assistant turn.
	const bg = bash('background-id', 'echo background');
	const task = { id: bg.id, command: 'echo background', startedAt: time, output: 'existing output', cwd };
	for (const [state, visual, label] of [['background', 'background', '执行命令'], ['interrupted', 'interrupted', 'Interrupted'], ['stopped', 'cancelled', 'Cancelled']]) {
		await send([user('bg-user', '后台任务'), assistant('bg-assistant', bg), result(bg)], { backgroundCommands: [{ ...task, state }] });
		const header = page.locator(`.process-group[data-tool-state="${visual}"] > button`);
		await header.waitFor();
		assert.match(await header.innerText(), new RegExp(label));
		if (state !== 'stopped') assert.equal(await header.getAttribute('aria-expanded'), 'true');
	}
	// The outer Read group exposes a failure even if another file succeeded.
	const reads = ['one', 'two', 'three'].map(id => ({ id, type: 'toolCall', name: 'read', argumentsText: JSON.stringify({ path: `/workspace/${id}.ts` }) }));
	const readTranscript = [user('read-user', '读取三个文件'), assistant('read-assistant', ...reads), ...reads.map(call => ({ ...result(call), toolName: 'read', durationMs: 49 }))];
	await send(readTranscript);
	const readGroup = page.locator('.read-group > .tool-card-head > .change-card-toggle');
	await readGroup.waitFor();
	assert.equal((await readGroup.innerText()).trim(), '读取 3 个文件');
	await readGroup.press('Enter');
	assert.equal(await page.locator('.read-group-items .toolcall-read').count(), 3);
	await readGroup.press('Space');
	// Start a fresh group so the failure exercises its default disclosure.
	await send([user('reset-read', '读取')]);
	await readGroup.waitFor({ state: 'detached' });
	await send(readTranscript);
	await readGroup.waitFor();
	assert.equal(await readGroup.getAttribute('aria-expanded'), 'false');
	readTranscript.at(-1).isError = true;
	await send(readTranscript);
	await page.locator('.read-group[data-tool-state="failed"] .toolcall-read.err .toolcall-body').waitFor();
	await readGroup.click();
	await send(readTranscript);
	assert.equal(await readGroup.getAttribute('aria-expanded'), 'false');
	const described = Array.from({ length: 5 }, (_, i) => ({
		...bash('described-' + i, ''), argumentsText: JSON.stringify({ command: 'echo ' + i, description: '验证步骤 ' + i }),
	}));
	await send([user('descriptions', '验证'), ...described.flatMap(call => [assistant(call.id + '-message', call), result(call)])]);
	const describedHead = page.locator('.process-group-head').first();
	await describedHead.press('Enter');
	assert.deepEqual(await page.locator('.bash-row-subtitle').allTextContents(), described.map((_, i) => '验证步骤 ' + i));
	await page.locator('.bash-row-head').first().press('Space');
	assert.equal(await page.locator('.bash-request-code').count(), 0);
	await page.getByText('原始命令', { exact: true }).first().press('Enter');
	assert.equal(await page.locator('.bash-request-code').first().innerText(), 'echo 0');
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.locator('.bash-shell-copy').first().click();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'echo 0');
	// A) Pure group collapsed: one header row with icon + plain label + chevron, no count.
	// 收起和展开必须是同一个组头：以前收起会换成没有箭头的 summary-line，两条
	// 其它方面完全一样的命令组就出现「有的有 › 有的没有」。
	await send(pureTranscript());
	const summary = page.locator('.process-group-head').first();
	await summary.filter({ hasText: "运行了 4 条命令" }).waitFor();
	await summary.waitFor();
	assert.match(await summary.innerText(), /运行了 4 条命令/);
	assert.equal(await page.locator('.process-group').first().evaluate(el => el.querySelector('.process-group-rows').hidden), true, 'settled group starts collapsed');
	assert.equal(await summary.locator('.process-group-icon').count(), 1);
	assert.equal(await summary.locator('.process-group-icon').evaluate(el => getComputedStyle(el).width), '16px');
	assert.equal(await summary.locator('.process-group-icon').evaluate(el => getComputedStyle(el).height), '16px');
	assert.equal(await summary.locator('.process-group-icon').evaluate(el => getComputedStyle(el).borderTopWidth), '0px', 'command group icon has no frame');
	assert.equal(await summary.locator('.process-group-icon').evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px');
	assert.equal(await summary.locator('.process-group-icon').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
	assert.equal(await summary.locator('.process-group-chevron').count(), 1, 'collapsed group keeps the same chevron as an expanded one');
	assert.equal(await summary.getAttribute('aria-expanded'), 'false');
	assert.equal(await summary.locator('.process-group-summary').evaluate(el => getComputedStyle(el).backgroundImage), 'none', 'completed title uses solid gray, not a streaming gradient');
	assert.equal(await summary.locator('.process-group-summary').evaluate(el => getComputedStyle(el).animationName), 'none');
	await send(pureTranscript(), { isStreaming: true, streamingMessage: assistant('reply', { type: 'text', text: '这个' }) });
	assert.equal(await summary.locator('.streaming-color').count(), 0);
	// 运行中只有状态灯表达执行，文案是静态可读文字（docs/ui-design.md 114 行）。
	assert.equal(await summary.locator('.process-group-summary').evaluate(el => getComputedStyle(el).animationName), 'none', 'running header text stays static');
	assert.equal(await summary.locator('.process-group-summary').evaluate(el => getComputedStyle(el).backgroundImage), 'none', 'running header text has no gradient sweep');
	assert.equal(await summary.locator('.process-group-summary').evaluate(el => getComputedStyle(el).webkitTextFillColor), await summary.locator('.process-group-summary').evaluate(el => getComputedStyle(el).color), 'running header text is painted in its own color, not a clipped gradient');
	await send(pureTranscript());
	await summary.locator('.streaming-color').waitFor({ state: 'detached' });
	const quietColor = await summary.locator('.process-group-summary').evaluate(el => getComputedStyle(el).color);
	const quietIconColor = await summary.locator('.process-group-icon').evaluate(el => getComputedStyle(el).color);
	await summary.screenshot({ path: '/tmp/pi-codex-bash-collapsed-light.png' });

	// B) Expand: header icon + adjacent chevron, guide-lined rows with terminal marks.
	await summary.click();
	const head = page.locator('.process-group-head').first();
	await head.waitFor();
	await page.mouse.move(1000, 500);
	assert.equal(await head.getAttribute('aria-expanded'), 'true');
	assert.equal(await head.locator('.process-group-icon').count(), 1);
	assert.equal(await head.locator('.process-group-icon').evaluate(el => getComputedStyle(el).width), '16px');
	assert.equal(await head.locator('.process-group-icon').evaluate(el => getComputedStyle(el).color), quietIconColor);
	assert.equal(await head.locator('.process-group-summary').evaluate(el => getComputedStyle(el).color), quietColor);
	assert.equal(await head.evaluate(el => getComputedStyle(el).fontWeight), '400');
	assert.equal(await head.evaluate(el => getComputedStyle(el).fontSize), '13px');
	assert.equal(await head.evaluate(el => getComputedStyle(el).lineHeight), '20px');
	assert(['0px', 'normal'].includes(await head.evaluate(el => getComputedStyle(el).letterSpacing)));
	assert.equal(await head.locator('.process-group-chevron').count(), 1);
	await page.locator('.bash-row.ok').first().waitFor();
	const commandRgb = await page.locator('.bash-row.ok .bash-row-subtitle').first().evaluate(el => {
		const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
		const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, 1, 1);
		context.fillStyle = getComputedStyle(el).color; context.fillRect(0, 0, 1, 1);
		return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
	});
	assert.deepEqual(commandRgb, [98, 98, 106], 'command text uses the neutral tool color on white');
	assert.equal(await page.locator('.bash-row.ok').count(), 4);
	assert.equal(await page.locator('.bash-row.ok .bash-row-icon').count(), 0, 'rows do not repeat the parent terminal icon');
	assert.equal(await page.locator('.bash-row.ok .command-status-dot.success').count(), 4, 'every successful command owns a neutral status light');
	const successDot = page.locator('.bash-row.ok .command-status-dot.success').first();
	assert.deepEqual(await commandDotStyle(successDot), { color: 'rgb(22, 163, 74)', width: '14px', height: '14px', animation: 'none', transition: '0.15s, 0.15s', opacity: '1', label: 'Done' });
	const dotBox = await successDot.boundingBox();
	const trackBox = await page.locator('.process-group.open .process-group-rows').first().boundingBox();
	const labelBox = await page.locator('.bash-row-subtitle').first().boundingBox();
	assert(Math.abs(dotBox.x + dotBox.width / 2 - trackBox.x - 0.5) <= 1);
	assert.equal(labelBox.x - dotBox.x - dotBox.width, 8);
	assert.equal(await successDot.getAttribute('title'), 'Done');
	assert.equal(await page.locator('.bash-row.ok :is(.bash-row-title, .bash-row-sep, .bash-row-stats, .bash-extra-lines)').count(), 0, 'successful rows contain only the command');
	// GPT-style rows: the chevron slot exists but stays invisible until hover/focus/expand.
	const rowArrow = page.locator('.bash-row.ok .bash-row-content > svg').first();
	assert.equal(await page.locator('.bash-row.ok .bash-row-content > svg').count(), 4, 'every successful row reserves the chevron slot');
	await page.mouse.move(1000, 900);
	assert.equal(await rowArrow.evaluate(el => getComputedStyle(el).opacity), '1', 'the chevron follows the title');
	const trackStyle = await page.locator('.process-group.open .process-group-rows').first().evaluate(el => { const style = getComputedStyle(el); return { width: style.borderLeftWidth, color: style.borderLeftColor, transition: style.transitionDuration }; });
	assert.deepEqual(trackStyle, { width: '1px', color: await page.locator('.process-group-rows').first().evaluate(el => {const probe=document.createElement('i'); probe.style.color='var(--trace-rail)'; el.append(probe); const color=getComputedStyle(probe).color; probe.remove(); return color;}), transition: '0.15s' }, 'command track uses the specified color and transition');
	// 行列表贴着引导线：线到命令文字只留 14px（曾为 32px，用户反馈太宽）。
	const indent = await page.evaluate(() => {
		const rows = document.querySelector('.process-group.open .process-group-rows').getBoundingClientRect();
		const text = document.querySelector('.bash-row.ok .bash-row-subtitle').getBoundingClientRect();
		return Math.round(text.left - (rows.left + 1));
	});
	assert(Math.abs(indent - 15) <= 1, `guide line to command text matches the reference spacing (got ${indent}px)`);
	const cmd = page.locator('[data-tool-call-id="p2"] .bash-row-subtitle');
	assert.equal(await cmd.textContent(), 'rg');
	assert.equal(await cmd.evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap');
	assert.equal(await cmd.evaluate(el => getComputedStyle(el).textOverflow), 'ellipsis');
	assert.match(await cmd.evaluate(el => getComputedStyle(el).fontFamily), /JetBrains Mono/);
	assert.equal(await cmd.evaluate(el => getComputedStyle(el).fontWeight), '400');
	assert.equal(await cmd.evaluate(el => getComputedStyle(el).fontSize), '13px');
	assert.equal(await cmd.evaluate(el => getComputedStyle(el).lineHeight), '20px');
	assert(['0px', 'normal'].includes(await cmd.evaluate(el => getComputedStyle(el).letterSpacing)));
	const titleX = await head.locator('.process-group-summary').evaluate(el => el.getBoundingClientRect().left);
	const commandX = await cmd.evaluate(el => el.getBoundingClientRect().left);
	const referenceGeometry = await commandGeometry(page);
	assert(Math.abs(commandX - titleX) <= 16, `command text stays close to the title line (got ${commandX - titleX}px)`);
	const firstRowBox = await page.locator('.bash-row.ok .bash-row-head').nth(0).boundingBox();
	const secondRowBox = await page.locator('.bash-row.ok .bash-row-head').nth(1).boundingBox();
	assert.equal(firstRowBox.height, 30);
	assert.equal(Math.round(secondRowBox.y - firstRowBox.y - firstRowBox.height), 2);
	assert.equal(Math.round(firstRowBox.width), Math.round((await page.locator('.bash-row.ok').first().boundingBox()).width));
	assert.equal(Math.round(secondRowBox.y + secondRowBox.height / 2 - firstRowBox.y - firstRowBox.height / 2), 32, 'command row centers keep the reference breathing room');
	assert.notEqual(await head.locator('.process-group-chevron').evaluate(el => getComputedStyle(el).transform), 'none');
	const restCommandColor = await cmd.evaluate(el => getComputedStyle(el).color);
	const restBackground = await page.locator('[data-tool-call-id="p2"] .bash-row-head').evaluate(el => getComputedStyle(el).backgroundColor);
	assert.equal(restBackground, 'rgba(0, 0, 0, 0)', 'successful commands have a transparent background');
	await page.locator('[data-tool-call-id="p2"] .bash-row-head').hover();
	assert.notEqual(await cmd.evaluate(el => getComputedStyle(el).color), restCommandColor, 'hovered command darkens like the reference');
	await page.waitForTimeout(200);
	assert.notEqual(await page.locator('[data-tool-call-id="p2"] .bash-row-content').evaluate(el => getComputedStyle(el).backgroundColor), restBackground, 'hover reveals the neutral row background');
	await page.waitForTimeout(200);
	assert.equal(await page.locator('[data-tool-call-id="p2"] .bash-row-content > svg').evaluate(el => getComputedStyle(el).opacity), '1', 'hover reveals the trailing chevron');
	const longRow = page.locator('[data-tool-call-id="p3"] .bash-row-subtitle');
	assert.equal(await longRow.textContent(), 'cat → echo → cat → cat +2');
	await page.locator('.process-group').first().screenshot({ path: '/tmp/pi-codex-bash-reference-hover.png' });
	await page.mouse.move(1000, 500);

	// C) Row click opens the detail card; header click collapses.
	await page.locator('[data-tool-call-id="p2"] .bash-row-head').click();
	await page.locator('[data-tool-call-id="p2"] .trace-command-source summary').click();
	await page.locator('[data-tool-call-id="p2"] .bash-request-code').waitFor();
	assert.match(await page.locator('[data-tool-call-id="p2"] .bash-request-code').textContent(), /rg -n todo src/);
	assert.match(await page.locator('[data-tool-call-id="p2"] .bash-shell-card .bash-detail-heading').innerText(), /Shell/);
	assert.equal(await page.locator('[data-tool-call-id="p2"] .bash-request-card').count(), 0);
	assert.equal(await page.locator('[data-tool-call-id="p2"] .bash-response-card .bash-detail-heading').count(), 0);
	assert.equal(await page.locator('[data-tool-call-id="p2"] .bash-shell-status').count(), 0);
	await page.mouse.move(0, 0);
	await page.waitForTimeout(200);
	const shellControls = page.locator('[data-tool-call-id="p2"] .bash-shell-card .bash-detail-controls');
	assert.equal(await shellControls.getByRole('button', {name:'复制命令'}).isVisible(), true);
	const more = shellControls.locator('summary');
	await more.focus();
	await more.press('Enter');
	const wrap = shellControls.getByRole('button', {name:'换行'});
	await wrap.click();
	assert.equal(await wrap.getAttribute('aria-pressed'), 'false');
	assert.equal(await shellControls.getByRole('button', {name:'复制输出'}).isVisible(), true);
	await wrap.press('Escape');
	assert.equal(await more.evaluate(el => el === document.activeElement), true);
	await page.locator('.process-group').first().screenshot({ path: '/tmp/pi-codex-bash-detail-reference.png' });
	await page.locator('[data-tool-call-id="p2"] .bash-shell-card').hover();
	await page.waitForTimeout(150);
	assert.equal(await shellControls.locator('button').nth(0).evaluate(el => getComputedStyle(el).opacity), '1', 'hover does not change the stable actions');
	await page.mouse.move(0, 0);
	assert.equal(await page.locator('[data-tool-call-id="p2"] .bash-row-body').evaluate(el => getComputedStyle(el).borderLeftWidth), '0px', 'Shell detail has no outer border');
	assert(await page.locator('[data-tool-call-id="p2"] .bash-row-body').evaluate(el => { const style = getComputedStyle(el); return style.borderLeftColor === style.borderTopColor; }), 'detail guide matches the other card borders');
	await head.click();
	await page.locator('.process-group-head').first().waitFor();
	assert.equal(await page.locator('.bash-row:visible').count(), 0);

	// D) Keyboard Enter expands; pi:reveal-tool jumps open.
	await page.locator('.process-group-head').first().focus();
	await page.keyboard.press('Enter');
	await page.locator('.bash-row').first().waitFor();
	await page.locator('.process-group-head').first().click();
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('pi:reveal-tool', { detail: { toolCallId: 'p0' } })));
	await page.locator('[data-tool-call-id="p0"] .bash-row-body').waitFor();

	// E) Mixed group (thinking + commands) uses the plain label without count or collapsed thought time.
	const mixed = [assistant('a-mix', { type: 'thinking', thinking: 'plan', durationMs: 2000 }, bash('m0', 'echo a'), bash('m1', 'echo b')), result(bash('m0', 'echo a')), result(bash('m1', 'echo b'))];
	await send([user('u-mix', '混合'), ...mixed]);
	const mixSummary = page.locator('.process-group-head').first();
	await mixSummary.waitFor();
	assert.match(await mixSummary.innerText(), /运行了 2 条命令/);
	assert.doesNotMatch(await mixSummary.innerText(), /Thought/, 'collapsed thought time is omitted like GPT Desktop');
	assert.equal(await page.locator('.thinking-stream:not(.live)').count(), 0, 'completed thinking leaves no duration row');
	await mixSummary.click();
	const mixHead = page.locator('.process-group-head').first();
	await mixHead.waitFor();
	assert.equal(await mixHead.locator('.process-group-thought').count(), 0, 'expanded settled header has no thought summary');
	assert.equal(await mixHead.locator('.process-group-dot').count(), 0);
	await page.locator('.process-group').first().screenshot({ path: '/tmp/pi-codex-bash-mixed-expanded.png' });

	// F) Single command: the same header, timeline and command chip as a multi-command group.
	// 单条命令默认收起（2026-11 用户决定「运行命令是默认不展开」），点开后才出现组头与行。
	const single = bash('s0', 'echo single');
	await send([user('u-single', '单条'), assistant('a-s0', single), result(single)]);
	const singleCollapsed = page.locator('.process-group.single-command > .process-group-head');
	await singleCollapsed.waitFor();
	assert.equal(await page.locator('.process-group.single-command > .process-group-rows').evaluate(el => el.hidden), true, 'a settled single command starts collapsed');
	assert.equal(await singleCollapsed.getAttribute('aria-expanded'), 'false');
	await singleCollapsed.click();
	await page.locator('.single-command .bash-row.ok').first().waitFor();
	const singleHead = page.locator('.process-group.single-command > .process-group-head.single-head');
	assert.equal(await singleHead.count(), 1, 'settled single command keeps a quiet label row');
	assert.match(await singleHead.innerText(), /运行了命令/);
	assert.equal(await singleHead.locator('.process-group-chevron').count(), 1, 'single and multi-command headers share the same chevron');
	assert.equal(await singleHead.evaluate(el => el.tagName), 'BUTTON', 'the single-command header is clickable');
	assert.equal(await singleHead.getAttribute('aria-expanded'), 'true');
	assert.equal(await page.locator('.process-group.single-command > .process-group-head').count(), 1, 'expanded single command keeps the same header row');
	assert.equal(await page.locator('.single-command .command-status-dot.success').count(), 1, 'single commands use the same success light');
	assert.equal(await page.locator('.single-command .bash-row-icon').count(), 0, 'single commands drop the repeated terminal icon');
	assert.equal(await page.locator('.single-command > .process-group-rows').evaluate(el => getComputedStyle(el).borderLeftWidth), '1px', 'single commands use the same timeline');
	const blockStyle = await page.locator('.single-command .bash-row.ok > .bash-row-head').first().evaluate(el => { const s = getComputedStyle(el); return { bg: s.backgroundColor, radius: s.borderRadius, paddingLeft: s.paddingLeft, paddingTop: s.paddingTop, dotWidth: getComputedStyle(el.querySelector('.command-status-dot')).width }; });
	assert.equal(blockStyle.bg, 'rgba(0, 0, 0, 0)', 'single command row has a transparent background');
	assert.equal(blockStyle.radius, '6px', 'command block uses the diff-card radius');
	assert.equal(blockStyle.paddingLeft, '0px', 'command text starts at the shared row padding');
	assert.equal(blockStyle.paddingTop, '2px', 'single and multi-command chips share vertical padding');
	assert.equal(blockStyle.dotWidth, '14px', 'single and multi-command rows share the same status light');
	assert.deepEqual(await commandGeometry(page), referenceGeometry, 'single and multi-command groups share the same geometry');
	await page.evaluate(() => document.documentElement.dataset.appearance = 'dark');
	await page.waitForTimeout(200);
	assert.equal((await commandDotStyle(page.locator('.single-command .command-status-dot.success'))).color, 'rgb(74, 222, 128)', 'success light uses its dark-theme token');
	assert(await page.locator('.single-command > .process-group-rows').evaluate(el => { const probe = document.createElement('span'); probe.style.color = 'var(--trace-rail)'; el.append(probe); const matches = getComputedStyle(el).borderLeftColor === getComputedStyle(probe).color; probe.remove(); return matches; }), 'track follows the selected theme token');
	await page.locator('.process-group.single-command').screenshot({ path: '/tmp/pi-command-status-dark.png' });
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	await page.waitForTimeout(200);
	const commandText = page.locator('.single-command .bash-row-subtitle > span').first();
	assert.equal(await commandText.evaluate(el => getComputedStyle(el).animationName), 'none');
	await page.locator('.process-group.single-command').screenshot({ path: '/tmp/pi-codex-bash-single-expanded.png' });
	await singleHead.click();
	const collapsedSingle = page.locator('.process-group.single-command > .process-group-head');
	await collapsedSingle.waitFor();
	assert.equal(await page.locator('.single-command > .process-group-rows').evaluate(el => el.hidden), true, 'the header collapses the command block');
	await collapsedSingle.focus();
	await page.keyboard.press('Enter');
	await singleHead.waitFor();
	assert.equal(await page.locator('.single-command > .process-group-rows').evaluate(el => el.hidden), false, 'Enter restores the command block');
	await send([user('u-single-live', '运行单条')], { isStreaming: true, streamingMessage: assistant('a-single-live', single) });
	await page.locator('.single-command[data-tool-state=queued] > button').click();
	await page.locator('.single-command .bash-row.run').first().waitFor();
	assert.equal(await commandText.evaluate(el => getComputedStyle(el).animationName), 'chat-thinking-flow', 'queued commands use the same shimmer as running commands');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	assert.equal(await commandText.evaluate(el => getComputedStyle(el).animationName), 'none');
	await page.emulateMedia({ reducedMotion: 'no-preference' });

	await send([user('u-fast', '快速命令'), assistant('a-first', pure[0]), result(pure[0]), assistant('a-next', {type:'text', text:'Checking diff'}, single), result(single)], {isStreaming:true});
	// 命令组默认收起：当前步骤在收起行里不可见，需要先点开组头再看文字。
	const current = page.locator('[data-tool-call-id="s0"] .current-command-step');
	const fastGroup = page.locator('.process-group', { has: page.locator('[data-tool-call-id="s0"]') }).last();
	await fastGroup.locator('.process-group-head').click();
	await current.waitFor();
	assert.equal(await current.evaluate(el => getComputedStyle(el).animationName), 'none', 'the current step reads as static gray text while running');
	assert.equal(await page.locator('[data-tool-call-id="p0"] .bash-row-subtitle > span').evaluate(el => getComputedStyle(el).animationName), 'none');

	await send(pureTranscript(), { isStreaming: true });
	const group = page.locator('.process-group').first();
	await group.locator('.process-group-head').waitFor();
	await group.locator('.process-group-head').click();
	const labels = group.locator('.bash-row-subtitle > span');
	await labels.last().waitFor();
	assert.equal(await labels.count(), pure.length);
	assert.deepEqual(await labels.evaluateAll(nodes => nodes.map(el => getComputedStyle(el).animationName)),
		pure.map(() => 'none'));

	await group.locator(".process-group-head").click();
	await group.locator(".process-group-head").waitFor();

	// 文案不再循环流光：同一元素隔一段时间两次截图必须逐像素一致（docs/ui-design.md 114 行）。
	const staticFrames = async label => {
		const first = await label.screenshot();
		await page.waitForTimeout(220);
		return { first, second: await label.screenshot() };
	};

	// A failure after a long success sequence stays visible, with its output.
	const many = Array.from({ length: 35 }, (_, i) => bash(`many-${i}`, `echo ${i}`));
	const failure = bash('visible-failure', 'false');
	await send([user('many', '检查项目'), ...many.flatMap(c => [assistant(`a-${c.id}`, c), result(c)]), assistant('a-failure', failure), { ...result(failure, 'fixture error'), details: {exitCode: 2} }]);
	await group.locator('.bash-row[data-tool-state="failed"] .bash-row-body').waitFor();
	assert.match(await group.locator('.process-count.failed').innerText(), /1 项失败/);
	await group.getByRole('button', {name:'复制报错'}).click();
	assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Failed.*2\nfixture error/);
	const frames = await staticFrames(group.locator('.process-group-summary'));
	assert(frames.first.equals(frames.second));

	// G) Running group auto-expands; pending, running and success use real command status lights.
	const done = bash('r0', 'echo done');
	const live = bash('live', 'sleep 5');
	await send([...pureTranscript(), assistant('next-section', { type: 'text', text: '接下来运行检查。' }), assistant('a-r0', done), result(done)], { isStreaming: true, streamingMessage: assistant('a-live', live, { type: 'thinking', thinking: 'Internal text', displaySummary: 'Check the current state.' }) });
	const runHead = page.locator('.process-group.run .process-group-head').first();
	await runHead.waitFor();
	const completedTitle = page.locator('.process-group-head .process-group-summary').first();
	assert.equal(await completedTitle.evaluate(el => getComputedStyle(el).animationName), 'none', 'earlier commands stay static while the next group runs');
	const runningLabel = runHead.locator('.process-group-summary');
	assert.equal(await runningLabel.evaluate(el => getComputedStyle(el).animationName), 'none');
	assert.doesNotMatch(await runHead.innerText(), /等待运行/);
	await runHead.click();
	assert.equal(await runHead.getAttribute('aria-expanded'), 'true');
	assert.equal(await runHead.locator('.process-group-status').count(), 0);
	assert.equal(await runHead.locator('.process-group-summary').evaluate(el => getComputedStyle(el).animationName), 'none', 'command group title stays static while running');
	assert.equal(await runHead.locator('.process-group-thought').count(), 0, 'thinking has its own row');
	await page.locator('.bash-row.run').first().waitFor();
	const liveDot = page.locator('[data-tool-call-id="live"] .command-status-dot');
	await liveDot.waitFor();
	assert.deepEqual(await commandDotStyle(liveDot), { color: 'rgb(119, 119, 128)', width: '14px', height: '14px', animation: 'none', transition: '0.15s, 0.15s', opacity: '1', label: 'Queued' }, 'a tool call waits in gray until execution actually starts');
	const [pendingContrast] = await contrastRatios(page, '[data-tool-call-id="live"] .command-status-dot.pending', null, 'backgroundColor');
	assert(pendingContrast.ratio >= 3, `pending light has non-text contrast against its command chip: ${JSON.stringify(pendingContrast)}`);
	const pendingStats = page.locator('[data-tool-call-id="live"] .bash-row-stats');
	assert.equal(await pendingStats.count(), 0);
	await page.locator('.process-group:has([data-tool-call-id="live"])').screenshot({ path: '/tmp/pi-command-pending.png' });
	toolStatus({ toolCallId: 'live', toolName: 'bash', running: true, isError: false });
	const runningDot = page.locator('[data-tool-call-id="live"] .command-status-dot.running');
	await runningDot.waitFor();
	await page.waitForTimeout(180);
	const runningStyle = await commandDotStyle(runningDot);
	assert.notEqual(runningStyle.color, await runHead.locator('.process-group-icon').evaluate(el => getComputedStyle(el).color));
	assert.equal(runningStyle.animation, 'none');
	assert.equal(runningStyle.label, 'Running');
	assert.match(await runHead.innerText(), /执行命令/);
	assert.equal(await runningDot.evaluate(el => getComputedStyle(el).width), '14px');
	// 单条已完成命令与正在跑的命令各成一组（分组按运行批次拆开），所以先展开 r0 的组头再量对齐。
	await page.locator('.process-group', { has: page.locator('[data-tool-call-id="r0"]') }).last().locator('.process-group-head').click();
	await page.locator('[data-tool-call-id="r0"] .bash-row-subtitle').waitFor();
	const alignedCommandX = await page.locator('[data-tool-call-id="r0"] .bash-row-subtitle').evaluate(el => el.getBoundingClientRect().x);
	const runningCommandX = await page.locator('[data-tool-call-id="live"] .bash-row-subtitle').evaluate(el => el.getBoundingClientRect().x);
	assert(Math.abs(runningCommandX - alignedCommandX) <= 1, `running and settled commands share one text alignment (${runningCommandX} vs ${alignedCommandX})`);
	assert.equal(await page.locator('.bash-row.run .bash-row-icon').count(), 0, 'running rows use a status light, not another terminal icon');
	assert.equal(await page.locator('.process-group .running-indicator').count(), 0, 'no legacy running indicator remains in the command group');
	assert.equal(await page.locator('.bash-row.run .bash-row-stats, .tool-live-clock').count(), 0);
	const liveThought = page.locator('.thinking.live').first();
	await liveThought.waitFor();
	assert.equal(await liveThought.locator('.running-indicator').count(), 0);
	const liveSummary = liveThought.locator('.thinking-label');
	assert.equal(await liveThought.locator('.thinking-preview').innerText(), 'Check the current state.');
	assert.equal(await liveSummary.evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap');
	await liveThought.locator('.thinking-toggle').click();
	assert.equal(await liveThought.locator('.thinking-toggle').getAttribute('aria-expanded'), 'true');
	assert.equal(await liveThought.locator('.thinking-body').innerText(), 'Check the current state.');
	assert.equal(await liveSummary.count(), 1);
	await liveThought.locator('.thinking-toggle').click();
	await liveSummary.waitFor();
	assert.equal(await runHead.evaluate(el => getComputedStyle(el, '::after').content), 'none');
	assert.equal(await runHead.evaluate(el => getComputedStyle(el, '::before').display), 'none', 'the group head has no aggregate status light');
	await page.locator('.process-group:has([data-tool-call-id="live"])').screenshot({ path: '/tmp/pi-command-running.png' });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	assert.equal(await runHead.evaluate(el => getComputedStyle(el, '::after').content), 'none');
	const reducedRunning = await commandDotStyle(liveDot);
	assert.equal(reducedRunning.color, runningStyle.color, 'reduced motion keeps the running color');
	assert.equal(reducedRunning.animation, 'none');
	assert.equal(reducedRunning.transition, '0s');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	toolStatus({ toolCallId: 'live', toolName: 'bash', running: false, isError: false, durationMs: 1200 });
	const settledLiveDot = page.locator('[data-tool-call-id="live"] .command-status-dot.finished');
	await settledLiveDot.waitFor();
	const settledGroup = page.locator('.process-group:has([data-tool-call-id="live"])');
	const settledLabel = settledGroup.locator('.process-group-summary');
	await settledLabel.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
	assert.equal(await settledLabel.evaluate(el => getComputedStyle(el).backgroundImage), 'none');
	assert.equal(await settledLabel.innerText(), '运行了命令');
	await page.waitForTimeout(180);
	assert.equal((await commandDotStyle(settledLiveDot)).color, 'rgb(161, 161, 168)', 'finished commands use the neutral status dot');
	assert.equal((await commandDotStyle(settledLiveDot)).animation, 'none');
	await page.locator('.process-group:has([data-tool-call-id="live"])').screenshot({ path: '/tmp/pi-command-success.png' });
	await send([user('u-technical', '技术输出')], { isStreaming: true, streamingMessage: assistant('a-technical', { type: 'thinking', thinking: 'npm run build' }) });
	const technicalThought = page.locator('.thinking.live').first();
	await technicalThought.waitFor();
	assert.match(await technicalThought.locator('.thinking-status').innerText(), /Thinking|思考中/);
	assert.equal(await technicalThought.locator('.thinking-summary').count(), 0, 'technical-only content has no summary');
	assert(await technicalThought.locator('.thinking-toggle').isDisabled(), 'technical-only content has no actionable disclosure');
	assert.equal(await technicalThought.locator('.thinking-body').count(), 0);

	// H) Search-only groups keep their neutral timeline dot, distinct from command status lights.
	const grepCall = { type: 'toolCall', id: 'grep-only', name: 'grep', argumentsText: JSON.stringify({ pattern: 'TODO', path: 'src' }) };
	await send([user('u-grep-only', '搜索'), assistant('a-grep-only', grepCall), { ...result(grepCall, 'src/app.ts:1:TODO\n'), toolName: 'grep' }]);
	const searchSummary = page.locator('.process-group-head').first();
	await searchSummary.waitFor();
	await searchSummary.click();
	const searchHead = page.locator('.process-group.open:not(:has(.bash-row)) .grep-summary-head').first();
	await searchHead.waitFor();
	const searchDot = await searchHead.evaluate(el => {
		const style = getComputedStyle(el, '::before');
		const head = el.getBoundingClientRect();
		const rows = el.closest('.process-group-rows').getBoundingClientRect();
		return { content: style.content, color: style.backgroundColor, width: style.width, height: style.height, animation: style.animationName, center: head.left - 16, line: rows.left + 1 };
	});
	assert.notEqual(searchDot.content, 'none');
	assert.notEqual(searchDot.color, 'rgba(0, 0, 0, 0)');
	assert.equal(searchDot.width, '6px');
	assert.equal(searchDot.height, '6px');
	assert.equal(searchDot.animation, 'none');
	assert(Math.abs(searchDot.center - searchDot.line) <= 1, `search dot stays centered on the neutral timeline (${searchDot.center} vs ${searchDot.line})`);
	assert.equal(await searchHead.locator('.command-status-dot').count(), 0, 'search does not gain a command execution status light');
	await page.locator('.process-group.open').screenshot({ path: '/tmp/pi-grep-neutral-dot.png' });

	// I) English locale uses "Ran commands" (isolated context, no reload race).
	const enContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	await enContext.addInitScript(() => localStorage.setItem('pi-harness:lang', 'en'));
	const enPage = await enContext.newPage(); enPage.setDefaultTimeout(10000);
	const en = await attach(enPage);
	await en.send(pureTranscript());
	await enPage.locator('.process-group-head').first().waitFor();
	assert.match(await enPage.locator('.process-group-head').first().innerText(), /Ran 4 commands/);
	assert.equal(await enPage.locator('.process-group-head .process-group-icon').count(), 1);
	const audit = bash('audit-label', 'cd /repo && echo "=== smoke runner: which tests are aggregated ===" && ls tests');
	await en.send([user('audit-user', 'Review'), assistant('audit-message', audit), result(audit)]);
	await enPage.locator('.process-group-head').click();
	assert.equal(await enPage.locator('.bash-row-subtitle').innerText(), 'cd → echo → ls');
	await en.send([user('u-en-thinking', 'Thinking')], { isStreaming: true, streamingMessage: assistant('a-en-thinking', { type: 'thinking', thinking: 'Internal text', displaySummary: 'Check the current state.' }) });
	await enPage.locator('.thinking.live').waitFor();
	assert.equal(await enPage.locator('.thinking.live .thinking-preview').innerText(), 'Check the current state.');
	await enContext.close();

	// J) Cancelled / unexecuted commands keep the same action color when expanded.
	const cancelledAssistant = { ...assistant('a-cancelled', bash('cancelled', 'gh run watch 123')), stopReason: 'aborted' };
	await send([user('u-cancelled', '停止等待'), cancelledAssistant]);
	const cancelledGroup = page.locator('.process-group.empty');
	const cancelledHead = cancelledGroup.locator('.process-group-head');
	await cancelledHead.waitFor();
	const cancelledTitle = cancelledHead.locator('.process-group-summary > span');
	const cancelledTitleColor = await cancelledTitle.evaluate(el => getComputedStyle(el).color);
	await cancelledHead.click();
	await page.mouse.move(1000, 500);
	assert.equal(await cancelledHead.getAttribute('aria-expanded'), 'true');
	assert.equal(await cancelledTitle.evaluate(el => getComputedStyle(el).color), cancelledTitleColor, 'expanding a cancelled command does not reset its action color');
	await cancelledGroup.screenshot({ path: '/tmp/pi-codex-bash-cancelled.png' });

	// K) Dark mode + narrow viewports: icon stays, no horizontal overflow, no page errors.
	await send(pureTranscript());
	await page.locator('.process-group-head').first().waitFor();
	await page.evaluate(() => document.documentElement.dataset.platform = 'darwin');
	await page.locator('.process-group-head').first().click();
	const macCommand = page.locator('.bash-row.ok .bash-row-subtitle').first();
	await macCommand.waitFor();
	assert.match(await macCommand.evaluate(el => getComputedStyle(el).fontFamily), /JetBrains Mono/, 'macOS command summaries use the monospace stack');
	assert.equal(await macCommand.evaluate(el => getComputedStyle(el).fontWeight), '400');
	assert.equal(await macCommand.evaluate(el => getComputedStyle(el).fontSize), '13px');
	await page.mouse.move(1000, 500);
	await page.locator('.process-group').first().screenshot({ path: '/tmp/pi-codex-bash-command-font.png' });
	await page.locator('.process-group-head').first().click();
	await page.locator('.process-group-head').first().waitFor();
	await page.evaluate(() => document.documentElement.dataset.appearance = 'dark');
	await page.waitForTimeout(250);
	assert.equal(await page.locator('.process-group-head .process-group-icon').count(), 1);
	for (const width of [900, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await page.waitForTimeout(250);
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `overflow at ${width}`);
	}
	await page.screenshot({ path: '/tmp/pi-codex-bash-dark.png' });
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.locator('.process-group-head').first().click();
	await page.locator('.bash-row.ok').first().waitFor();
	assert.equal(await page.locator('.process-group-head').first().evaluate(el => getComputedStyle(el, '::after').content), 'none', 'completed groups do not retain the running line');
	await page.screenshot({ path: '/tmp/pi-codex-bash-light.png' });
	assert.deepEqual(errors, []);
	console.log('PASS Codex-style command group: collapsed icon line, guide-lined rows, detail card, keyboard/reveal, mixed plain label, single row, running, en locale, dark/narrow');
} finally {
	await browser?.close().catch(() => {});
	server?.kill('SIGTERM');
	await sleep(300);
	rmSync(root, { recursive: true, force: true });
}