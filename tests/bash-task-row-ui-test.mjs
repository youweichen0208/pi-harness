// bash_task 是后台命令的 list/read/stop 控制，本质仍是命令运行：
// 它必须与 bash 同组渲染成「运行了命令」里的命令行（`bash_task list`），
// 不再落回带「参数/输出」的通用工具卡片。Model-free, deterministic fixture.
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
const port = 9418;
assert.equal(await portUp(port), false, `Port ${port} busy`);
const root = mkdtempSync(join(tmpdir(), 'pi-bash-task-row-'));
const cwd = join(root, 'workspace'); mkdirSync(cwd);
writeFileSync(join(cwd, 'README.md'), '# bash_task row review\n');
const time = Date.now();
const bash = (id, command) => ({ type: 'toolCall', id, name: 'bash', argumentsText: JSON.stringify({ command }) });
const task = (id, args) => ({ type: 'toolCall', id, name: 'bash_task', argumentsText: JSON.stringify(args) });
const result = (call, text = 'ok\n') => ({ id: `r-${call.id}`, role: 'toolResult', toolCallId: call.id, toolName: call.name, isError: false, details: { exitCode: 0 }, content: [{ type: 'text', text }] });
const assistant = (id, ...content) => ({ id, role: 'assistant', timestamp: time, content });
const user = (id, text) => ({ id, role: 'user', timestamp: time, content: [{ type: 'text', text }] });
const listCall = task('t0', { action: 'list' });
const listOutput = JSON.stringify([{ id: 'toolu_x', state: 'done' }], null, 2);
let server, browser;
const indicatorStyle = dot => dot.evaluate(el => { const style = getComputedStyle(el); return { color: style.backgroundColor, animation: style.animationName, label: el.getAttribute('aria-label') }; });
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
	return { send };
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
	const { send } = await attach(page);

	// A) bash + bash_task 混合：收起为一行「运行了命令」，没有通用工具卡片。
	const run = bash('b0', 'echo hi');
	await send([user('u-mix', '看看后台'), assistant('a-b0', run), result(run), assistant('a-t0', listCall), result(listCall, listOutput)]);
	const summary = page.locator('.process-group-head').first();
	await summary.waitFor();
	assert.match(await summary.innerText(), /运行了 2 条命令/);
	assert.equal(await page.locator('.toolcall').count(), 0, 'bash_task no longer renders a generic tool card');
	assert.equal(await page.locator('.toolcall-parameters').count(), 0, 'no 参数 section for bash_task');

	// B) 展开后 bash_task 是同款命令行：终端图标 + `bash_task list` 摘要。
	await summary.click();
	await page.locator('[data-tool-call-id="t0"].bash-row.ok').waitFor();
	assert.equal(await page.locator('.bash-row.ok').count(), 2, 'bash and bash_task share one command list');
	assert.equal(await page.locator('[data-tool-call-id="t0"] .bash-row-subtitle').textContent(), 'bash_task list');
	assert.equal(await page.locator('[data-tool-call-id="t0"] .bash-row-icon').count(), 0);
	assert.equal(await page.locator('[data-tool-call-id="t0"] .command-status-dot.success').count(), 1, 'bash_task uses the same success light as bash');

	// C) 点击行展开 Shell 卡：命令与原始输出都在，复制取展示的命令行。
	await page.locator('[data-tool-call-id="t0"] .bash-row-head').click();
	await page.locator('[data-tool-call-id="t0"] .bash-request-code').waitFor();
	assert.match(await page.locator('[data-tool-call-id="t0"] .bash-request-code').textContent(), /bash_task list/);
	assert.match(await page.locator('[data-tool-call-id="t0"] .bash-response-card').innerText(), /toolu_x/);

	// D) read/stop 带 id 的调用摘要包含动作与目标。
	const readCall = task('t1', { action: 'read', id: 'toolu_x', cursor: 12 });
	const stopCall = task('t2', { action: 'stop', id: 'toolu_x' });
	await send([user('u-rs', '读取并停止'), assistant('a-t1', readCall), result(readCall, 'output\n'), assistant('a-t2', stopCall), result(stopCall, 'stopped\n')]);
	await page.locator('.process-group-head').first().click();
	await page.locator('[data-tool-call-id="t1"].bash-row.ok').waitFor();
	assert.equal(await page.locator('[data-tool-call-id="t1"] .bash-row-subtitle').textContent(), 'bash_task read toolu_x --cursor 12');
	assert.equal(await page.locator('[data-tool-call-id="t2"] .bash-row-subtitle').textContent(), 'bash_task stop toolu_x');

	// E) 单条 bash_task：与多命令共用组头、时间线和命令胶囊。
	await send([user('u-single', '单独查看'), assistant('a-single', listCall), result(listCall, listOutput)]);
	// 单条命令默认收起（2026-11）：先确认收起态，再点开看行。
	await page.locator('.process-group.single-command > .process-group-head').first().click();
	await page.locator('.single-command .bash-row.ok').first().waitFor();
	assert.equal(await page.locator('.process-group.single-command > .process-group-head.single-head').count(), 1);
	assert.equal(await page.locator('.single-command > .process-group-head[aria-expanded="true"]').count(), 1, 'the same header expands the single command');
	assert.equal(await page.locator('.single-command .bash-row-subtitle').textContent(), 'bash_task list');

	// F) pi:reveal-tool 定位 bash_task 行仍然有效。
	await send([user('u-reveal', '定位'), assistant('a-b0', run), result(run), assistant('a-t0', listCall), result(listCall, listOutput)]);
	await page.locator('.process-group:has([data-tool-call-id="b0"]):has([data-tool-call-id="t0"])').waitFor();
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('pi:reveal-tool', { detail: { toolCallId: 't0' } })));
	await page.locator('[data-tool-call-id="t0"] .bash-row-body').waitFor();

	// G) 无输出的失败/中断后台命令是终态一行：红色状态灯已说明结果，不再展开
	// 重复命令的 Shell 卡 + 错误页脚（用户截图：中断的 npm run dev，0 行）。
	const devCall = bash('dev1', 'npm run dev');
	await send([user('u-dev', '起服务'), assistant('a-dev', devCall)], { backgroundCommands: [{ id: 'dev1', state: 'interrupted', startedAt: time - 5000, endedAt: time, output: '', cursor: 0 }] });
	const quietRow = page.locator('[data-tool-call-id="dev1"].bash-row.err');
	await quietRow.waitFor();
	assert.equal(await quietRow.locator('.bash-row-head').isDisabled(), true, 'a quiet failure cannot expand');
	assert.equal(await quietRow.locator('.bash-row-head').getAttribute('aria-expanded'), 'false');
	assert.equal(await quietRow.locator('.bash-row-body').count(), 0, 'no redundant Shell body under a 0-line failure');
	assert.equal(await quietRow.locator('.bash-shell-card').count(), 0);
	assert.deepEqual(await indicatorStyle(quietRow.locator('.command-status-dot.interrupted')), { color: 'rgb(133, 133, 140)', animation: 'none', label: '执行中断' }, 'interrupted commands show a static gray light');
	assert.equal(await quietRow.locator('.bash-row-content > svg').evaluate(el => getComputedStyle(el).visibility), 'hidden', 'chevron slot stays but the glyph hides');
	const failureAlignment = await page.evaluate(() => {
		const group = document.querySelector('.process-group');
		const rows = group.querySelector('.process-group-rows');
		const title = group.querySelector('.process-group-summary');
		const row = document.querySelector('[data-tool-call-id="dev1"]');
		const text = row.querySelector('.bash-row-subtitle').getBoundingClientRect();
		const state = row.querySelector('.command-status-dot').getBoundingClientRect();
		return { textX: text.x, titleX: title.getBoundingClientRect().x, stateCenter: state.x + state.width / 2, lineX: rows.getBoundingClientRect().x + 1 };
	});
	assert(Math.abs(failureAlignment.textX - failureAlignment.titleX) <= 16, `failed command aligns with the group label (${failureAlignment.textX} vs ${failureAlignment.titleX})`);
	assert(Math.abs(failureAlignment.stateCenter - failureAlignment.lineX) <= 1, `failure light sits on the timeline (${failureAlignment.stateCenter} vs ${failureAlignment.lineX})`);
	await page.locator('.process-group:has([data-tool-call-id="dev1"])').screenshot({ path: '/tmp/pi-command-failed.png' });
	await quietRow.locator('.bash-row-head').click({ force: true }).catch(() => {});
	assert.equal(await quietRow.locator('.bash-row-body').count(), 0, 'clicking a quiet failure reveals nothing');

	// H) 有输出的失败后台命令仍然展开错误输出（有用的那一半保留）。
	await send([user('u-dev2', '再起'), assistant('a-dev2', devCall)], { backgroundCommands: [{ id: 'dev1', state: 'failed', startedAt: time - 5000, endedAt: time, exitCode: 1, output: 'Error: listen EADDRINUSE: port 5173', cursor: 0 }] });
	const loudRow = page.locator('[data-tool-call-id="dev1"].bash-row.err');
	await loudRow.waitFor();
	await page.waitForFunction(() => { const head = document.querySelector('[data-tool-call-id="dev1"] .bash-row-head'); return head && !head.disabled; }, null, { timeout: 10000 });
	assert.equal(await loudRow.locator('.bash-row-head').isDisabled(), false, 'a failure with output stays expandable');
	assert.equal(await loudRow.locator('.bash-row-head').getAttribute('aria-expanded'), 'true');
	await loudRow.locator('.bash-row-body').waitFor();
	assert.match(await loudRow.locator('.bash-numbered-output').innerText(), /EADDRINUSE/);
	assert.deepEqual(await indicatorStyle(loudRow.locator('.command-status-dot.failed')), { color: 'rgb(161, 161, 168)', animation: 'none', label: '执行失败' });
	assert.match(await loudRow.locator('.bash-row-head').getAttribute('aria-label'), /执行失败.*退出码 1/);
	assert.equal(await loudRow.locator('.bash-failure-icon').getAttribute('title'), '执行失败 · 退出码 1');
	assert.equal(await loudRow.locator('.bash-row-stats').count(), 0);


	// I) One command moves through running, background, failure and user cancellation.
	await send([user('u-background', '后台运行'), assistant('a-background', devCall)], { backgroundCommands: [{ id: 'dev1', state: 'foreground', startedAt: time - 5000, output: '', cursor: 0 }] });
	const taskRunningDot = page.locator('[data-tool-call-id="dev1"] .command-status-dot.running');
	await taskRunningDot.waitFor();
	await page.waitForTimeout(180);
	const activeColor = await page.evaluate(() => {
		const probe = document.createElement('span');
		probe.style.color = 'var(--command-active-fg)';
		document.body.append(probe);
		const color = getComputedStyle(probe).color;
		probe.remove();
		return color;
	});
	assert.deepEqual(await indicatorStyle(taskRunningDot), { color: activeColor, animation: 'none', label: '正在运行' }, 'foreground execution uses the active theme color');
	const activeRow = page.locator('[data-tool-call-id="dev1"]');
	assert.match(await activeRow.locator('.bash-row-stats').innerText(), /已运行 \d+ 秒/);
	for (const appearance of ['light', 'dark']) {
		await page.evaluate(value => document.documentElement.dataset.appearance = value, appearance);
		const colors = await activeRow.evaluate(row => {
			const group = row.closest('.process-group');
			const neutral = getComputedStyle(row).getPropertyValue('--chat-tool-text').trim();
			const probe = document.createElement('span');
			probe.style.color = neutral;
			row.append(probe);
			const expected = getComputedStyle(probe).color;
			probe.remove();
			return [expected, getComputedStyle(group.querySelector('.process-group-summary')).color, getComputedStyle(row.querySelector('.bash-row-stats')).color];
		});
		assert.equal(colors[1], colors[0]);
		assert.equal(colors[2], colors[0]);
	}
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	await page.locator('.process-group:has([data-tool-call-id="dev1"])').screenshot({ path: '/tmp/pi-command-task-running.png' });
	await send([user('u-background', '后台运行'), assistant('a-background', devCall)], { backgroundCommands: [{ id: 'dev1', state: 'background', startedAt: time - 5000, output: 'ready\n', cursor: 6 }] });
	const backgroundDot = page.locator('[data-tool-call-id="dev1"] .command-status-dot.background');
	await backgroundDot.waitFor();
	await page.waitForTimeout(180);
	assert.deepEqual(await indicatorStyle(backgroundDot), { color: activeColor, animation: 'none', label: '后台运行中' }, 'background commands use the active theme color');
	assert.notEqual(await page.locator('[data-tool-call-id="dev1"] .bash-row-stats').evaluate(el => getComputedStyle(el).color), activeColor);
	const [backgroundContrast] = await contrastRatios(page, '[data-tool-call-id="dev1"] .command-status-dot.background', null, 'backgroundColor');
	assert(backgroundContrast.ratio >= 3, `background light has non-text contrast against its command chip: ${JSON.stringify(backgroundContrast)}`);
	await page.locator('.process-group:has([data-tool-call-id="dev1"])').screenshot({ path: '/tmp/pi-command-background.png' });
	await send([user('u-background', '后台运行'), assistant('a-background', devCall)], { backgroundCommands: [{ id: 'dev1', state: 'failed', startedAt: time - 5000, endedAt: time, exitCode: 1, output: 'ready\nfailed\n', cursor: 13 }] });
	const taskFailedDot = page.locator('[data-tool-call-id="dev1"] .command-status-dot.failed');
	await taskFailedDot.waitFor();
	await page.waitForTimeout(180);
	assert.deepEqual(await indicatorStyle(taskFailedDot), { color: 'rgb(161, 161, 168)', animation: 'none', label: '执行失败' }, 'the same background command switches to a static neutral timeline node');
	await page.locator('.process-group:has([data-tool-call-id="dev1"])').screenshot({ path: '/tmp/pi-command-task-failed.png' });
	await send([user('u-background', '后台运行'), assistant('a-background', devCall)], { backgroundCommands: [{ id: 'dev1', state: 'stopped', startedAt: time - 5000, endedAt: time, exitCode: 0, output: 'ready\n', cursor: 6 }] });
	const cancelledDot = page.locator('[data-tool-call-id="dev1"] .command-status-dot.cancelled');
	await page.locator('.process-group[data-tool-state=cancelled] > button').click();
	await cancelledDot.waitFor();
	await page.waitForTimeout(180);
	assert.deepEqual(await indicatorStyle(cancelledDot), { color: 'rgb(133, 133, 140)', animation: 'none', label: '已取消' }, 'user-stopped commands use a static gray cancelled light');
	assert.match(await page.locator('[data-tool-call-id="dev1"] .bash-row-stats').innerText(), /已取消/);
	await page.locator('.process-group:has([data-tool-call-id="dev1"])').screenshot({ path: '/tmp/pi-command-cancelled.png' });

	const broken = bash('broken', 'exit 1');
	await send([user('mixed', '检查任务'), assistant('run-dev', devCall), assistant('broken-msg', broken), {...result(broken), isError: true}], { backgroundCommands: [{ id: 'dev1', state: 'background', startedAt: time, output: '', cursor: 0 }] });
	const mixed = page.locator('.process-group:has([data-tool-call-id="broken"])');
	await mixed.locator('.process-count.failed').waitFor();
	assert.match(await mixed.locator('.process-group-head').textContent(), /执行命令.*1 项后台运行.*1 项失败/);
	assert.equal(await mixed.locator('.bash-background-detail').count(), 0);
	await mixed.locator('[data-tool-call-id="dev1"] .bash-row-head').click();
	assert.equal(await mixed.locator('[data-expanded-command]').textContent(), 'npm run dev');
	assert.equal(await mixed.locator('.bash-background-detail .bash-shell-card').count(), 0);
	await mixed.screenshot({ path: '/tmp/pi-command-mixed-states.png' });
	assert.equal((await mixed.locator('[data-tool-call-id="dev1"]').innerText()).split('npm run dev').length - 1, 1);

	const labeled = bash('labeled', 'cd /workspace && echo "═══ smoke runner: which tests are aggregated ═══" && npm test');
	await send([user('u-labeled', '测试'), assistant('a-labeled', labeled)], { backgroundCommands: [{ id: labeled.id, state: 'background', startedAt: time, output: '', cursor: 0 }] });
	const labeledRow = page.locator('[data-tool-call-id="labeled"].bash-row');
	await labeledRow.locator('.bash-row-head').click();
	await labeledRow.locator('.bash-background-detail').waitFor();
	assert.equal(await labeledRow.locator('.tool-live-clock').count(), 1);
	assert.equal(await labeledRow.locator('.bash-output-feedback, .bash-empty-output').count(), 0);
	assert.equal(await labeledRow.locator('.bash-row-subtitle').textContent(), '检查 Smoke 测试覆盖范围');
	assert.equal(await labeledRow.locator('.bash-request-code').textContent(), JSON.parse(labeled.argumentsText).command);
	await labeledRow.locator('.bash-row-head').click();
	assert.equal(await labeledRow.locator('.bash-background-detail').count(), 0);
	const checks = [
		bash('types', 'cd /workspace && (npm run typecheck 2>&1 | tail -20; echo "TYPECHECK_EXIT=$?")'),
		bash('unit', 'cd /workspace && (npx vitest run 2>&1 | tail -40)'),
	];
	await send([user('parallel', '验证'), assistant('parallel-checks', ...checks)], {
		backgroundCommands: checks.map(call => ({id:call.id, state:'background', startedAt:time, output:'', cursor:0})),
	});
	const parallel = page.locator('.process-group:has([data-tool-call-id="types"])');
	await parallel.locator('[data-tool-call-id="unit"] .bash-row-stats').waitFor();
	assert.deepEqual(await parallel.locator('.bash-row-subtitle').allTextContents(), ['运行类型检查', '运行 Vitest 测试']);
	assert.equal(await parallel.locator('.bash-row-body').count(), 0);
	const originalSize = page.viewportSize();
	for (const width of [375, 1280]) {
		await page.setViewportSize({width, height:800});
		assert(await parallel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await parallel.screenshot({path:`/tmp/pi-background-checks-${width}.png`});
	}
	await page.setViewportSize(originalSize);
	const auditLabels = [
		["smoke runner: which tests are aggregated", "检查 Smoke 测试覆盖范围"],
		["e2e browser tests not in CI", "查找未纳入 CI 的浏览器测试"],
		["TODO/loose-end docs/changes", "检查变更文档中的待办和遗留事项"],
		[null, "运行 Smoke 测试"],
		["index.ts structure: does it do too much?", "检查 index.ts 的职责范围"],
		["ClientSession 4k lines: method count & largest methods", "统计 ClientSession 方法数并查找最长方法"],
		["use-chat.ts reducer complexity", "分析 use-chat.ts 的 reducer 复杂度"],
		["top-level sdk dep surface: which server files import pi SDK", "检查哪些服务端文件导入了 pi SDK"],
		["i18n keys parity zh/en", "核对中英文翻译键是否一致"],
		["i18n structure", "检查国际化代码结构"],
		["accessibility / a11y basics in web", "检查网页基础无障碍支持"],
		["en key count", "统计英文翻译键数量"],
		["is a11y tested at all?", "检查是否有无障碍测试"],
		["hardcoded Chinese strings in web components (outside i18n)", "查找网页组件中未纳入国际化的中文文案"],
		["server hardcoded zh user-facing (should be ok?)", "核查服务端直接写入的中文用户提示"],
		["server zh messages returned as error/text to client", "检查服务端返回给客户端的中文错误和文本"],
		["deps: unmaintained / risk", "排查停止维护或存在风险的依赖"],
		["security: command execution surfaces", "审查命令执行入口"],
		["extension loading: arbitrary code exec from plugins dir", "检查扩展加载时执行插件目录代码的风险"],
		["html escaping in highlight paths", "检查高亮渲染时的 HTML 转义"],
		["BashGroup subtitleHtml source", "追踪 BashGroup 中 subtitleHtml 的来源"],
	];
	const auditCalls = auditLabels.map(([heading], i) => bash('audit-' + i, heading
		? 'cd /workspace && echo "═══ ' + heading + ' ═══" && ls'
		: 'cd /workspace && node tests/run-smoke.mjs 2>&1 | tail -25'));
	const results = auditCalls.map((call, i) => ({ ...result(call), isError: i === 8 || i === 12 }));
	await send([user('u-audit', '审查'), assistant('a-audit', ...auditCalls), ...results]);
	const auditGroup = page.locator('.process-group:has([data-tool-call-id="audit-0"])');
	const gaps = auditGroup.locator('.bash-range-toggle');
	await gaps.first().waitFor();
	assert.deepEqual(await gaps.allTextContents(), ['展开其余 5 条命令', '展开其余 3 条命令', '展开其余 8 条命令']);
	assert.deepEqual(await auditGroup.locator('.bash-row-subtitle').allTextContents(), [0, 1, 2, 8, 12].map(i => auditLabels[i][1]));
	await gaps.nth(1).click();
	assert.equal(await page.evaluate(() => document.activeElement.closest('.bash-row')?.dataset.toolCallId), 'audit-9');
	await gaps.first().click();
	await gaps.first().click();
	assert.deepEqual(await auditGroup.locator('.bash-row-subtitle').allTextContents(), auditLabels.map(([, label]) => label));
	await auditGroup.getByRole('button', { name: '收起部分命令' }).click();
	assert.equal(await gaps.count(), 3);
	await page.mouse.move(0, 0);
	await auditGroup.screenshot({ path: '/tmp/pi-command-progressive.png' });
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('pi:reveal-tool', {detail: { toolCallId: 'audit-18', search: true }})));
	await auditGroup.locator('[data-tool-call-id="audit-18"] .bash-row-body').waitFor();
	assert.deepEqual(errors, []);
	console.log('PASS bash_task row: merged commands, Shell details, reveal, pending/running/success/background/failed/cancelled status lights');
} finally {
	await browser?.close().catch(() => {});
	server?.kill('SIGTERM');
	await sleep(300);
	rmSync(root, { recursive: true, force: true });
}