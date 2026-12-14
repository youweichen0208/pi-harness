/** Keep legacy bash_task records readable without invoking any shell. */
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { captureClipboard, expandWork, jumpToTool, openTool } from "./lib/chat-actions.mjs";

const time = Date.now();
const bash = (id, command, description) => ({ type: 'toolCall', id, name: 'bash', argumentsText: JSON.stringify({ command, description }) });
const task = (id, args) => ({ type: 'toolCall', id, name: 'bash_task', argumentsText: JSON.stringify(args) });
const result = (call, text = 'ok\n') => ({ id: `r-${call.id}`, role: 'toolResult', toolCallId: call.id, toolName: call.name, isError: false, details: { exitCode: 0 }, content: [{ type: 'text', text }] });
const assistant = (id, ...content) => ({ id, role: 'assistant', timestamp: time, content });
const user = (id, text) => ({ id, role: 'user', timestamp: time, content: [{ type: 'text', text }] });
const listCall = task('t0', { action: 'list' });
const listOutput = JSON.stringify([{ id: 'toolu_x', state: 'done' }], null, 2);

await withSnapshotBrowser([["web", 1440, "zh"], ["web", 375, "en", "graphite"]], async ({ page, snapshot }) => {
	const clipboard = await captureClipboard(page);
	const send = messages => snapshot({ messages });
	const run = bash("b0", "echo hi");
	const group = [user("u0", "后台工作"), assistant("a0", run, listCall), result(run, "hi"), result(listCall, listOutput)];
	send(group);
	const summary = page.locator(".execution-summary");
	await summary.waitFor();
	assert.equal(await summary.innerText(), "Ran commands");
	assert.equal(await page.locator(".execution-tool").count(), 0);
	await summary.click();
	assert.equal(await page.locator('.execution-tool[data-tool-state="success"]').count(), 2);
	const list = await openTool(page, "t0");
	assert.equal(await list.locator(".execution-command").innerText(), "bash_task list");
	assert.equal(await list.locator(".execution-input code").textContent(), "bash_task list");
	assert.equal(await list.locator(".toolcall-parameters").count(), 0);
	assert.match(await list.locator(".execution-output").innerText(), /toolu_x/);
	await list.locator(".execution-input .copy-btn").click();
	assert.equal(await clipboard(), "bash_task list");
	await list.locator(".execution-controls .copy-btn").click();
	assert.equal(await clipboard(), listOutput);
	const read = task("t1", { action: "read", id: "toolu_x", cursor: 12 });
	const stop = task("t2", { action: "stop", id: "toolu_x" });
	send([user("u-rs", "读取并停止"), assistant("a-t1", read), result(read, "output"), assistant("a-t2", stop), result(stop, "stopped")]);
	await page.locator('.execution[data-work="tool:a-t1:t1"] .execution-summary').waitFor();
	await expandWork(page);
	for (const [id, action, args] of [["t1", "read", "toolu_x --cursor 12"], ["t2", "stop", "toolu_x"]]) {
		const row = await openTool(page, id);
		assert.equal(await row.locator(".execution-command").textContent(), "bash_task " + action);
		assert.equal(await row.locator(".execution-input code").textContent(), "bash_task " + action + " " + args);
	}
	const single = task("only", { action: "list" });
	send([user("single", "列出任务"), assistant("a-single", single), result(single, listOutput)]);
	await page.locator('[data-tool-call-id="only"]').waitFor();
	assert.equal(await summary.count(), 0);
	assert.equal(await page.locator(".execution-command").innerText(), "bash_task list");
	assert.equal(await page.locator(".execution-disclosure").getAttribute("aria-expanded"), "false");

	send(group);
	await page.locator('.execution[data-work="tool:a0:b0"]').waitFor();
	if (await summary.getAttribute("aria-expanded") === "true") await summary.click();
	const target = await jumpToTool(page, "a0", "t0");
	assert.equal(await target.locator(".execution-output pre").textContent(), listOutput);

	const dev = bash("dev", "npm run dev", "启动本地服务");
	const reason = "Error: listen EADDRINUSE: port 5173";
	send([user("failed", "启动"), assistant("a-failed", dev), { ...result(dev, reason), details: { exitCode: 1 }, isError: true }]);
	const failed = page.locator('[data-tool-call-id="dev"][data-tool-state="failed"]');
	await failed.waitFor();
	assert.equal(await failed.locator(".execution-subject").innerText(), "启动本地服务");
	assert.equal(await failed.locator(".execution-exit").innerText(), "exit 1");
	assert.equal(await failed.locator(".execution-input code").textContent(), "npm run dev");
	assert.equal(await failed.locator(".bash-line-text").textContent(), reason);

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
	const auditCalls = auditLabels.map(([heading, description], i) => bash('audit-' + i, heading
		? 'cd /workspace && echo "═══ ' + heading + ' ═══" && ls'
		: 'cd /workspace && node tests/run-smoke.mjs 2>&1 | tail -25', description));
	const results = auditCalls.map((call, i) => ({ ...result(call), isError: i === 8 || i === 12 }));
	send([user('u-audit', '审查'), assistant('a-audit', ...auditCalls), ...results]);
	// Two failures split three expandable ranges. Each range can be
	// visited independently and a jump opens only the requested range.
	await page.locator('[data-tool-call-id="audit-12"]').waitFor();
	assert.equal(await summary.count(), 3);
	const subjects = page.locator(".execution-subject");
	assert.deepEqual(await subjects.allTextContents(), [auditLabels[8][1], auditLabels[12][1]]);
	await summary.nth(1).press("Enter");
	assert.equal(await summary.nth(1).getAttribute("aria-expanded"), "true");
	assert.deepEqual(await subjects.allTextContents(), auditLabels.slice(8, 13).map(([, label]) => label));
	assert.equal(await page.locator(".execution-tool[data-tool-state=failed]").count(), 2);
	await expandWork(page);
	assert.deepEqual(await subjects.allTextContents(), auditLabels.map(([, label]) => label));
	for (const toggle of await summary.all()) await toggle.click();
	assert.equal(await subjects.count(), 2);
	const requested = await jumpToTool(page, "a-audit", "audit-18");
	await requested.locator(".execution-details").waitFor();
	assert.deepEqual(await summary.evaluateAll(nodes => nodes.map(el => el.getAttribute("aria-expanded"))), ["false", "false", "true"]);
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
});
console.log("PASS bash_task compatibility, source and output, failed calls and independently expandable ranges");
