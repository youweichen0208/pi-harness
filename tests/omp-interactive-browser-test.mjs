import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { expandWork } from "./lib/chat-actions.mjs";
import { textOf } from "./lib/omp-workbench.mjs";
import { planFixture, settings } from "./lib/omp-interactive.mjs";

await offlineCase("native-plan-browser", async c => {
	let listed = false;
	c.reply = body => {
		const reply = planFixture(body);
		if (listed || reply !== "execution-complete") return reply;
		listed = true;
		return { name: "todo", input: { op: "init", list: [{ phase: "Execute", items: ["Run regression checks"] }] } };
	};
	const w = await c.start({ settings });
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	const items = page.locator(".slash-menu .slash-name");
	const plan = page.locator(".omp-plan-card");
	await input.fill("/pl");
	await items.first().waitFor();
	assert.deepEqual((await items.allTextContents()).slice(0, 2), ["/plan","/plan-review"]);
	for (const name of ["plugins","goal","mcp","todo","debug","skills"]) {
		await input.fill("/" + name + " ");
		await items.first().waitFor();
		assert((await items.allTextContents()).some(text => text.startsWith("/" + name + " ")));
	}
	await input.fill("/goal bu");
	await input.press("Tab");
	assert.equal(await input.inputValue(), "/goal budget ");
	assert.equal(c.requests.length, 0);
	await c.browser.submit("/plan Design a test fixture");
	await plan.waitFor();
	const before = w.state.omp.interactive.review.id;
	await page.reload();
	await plan.waitFor();
	assert.equal(w.state.omp.interactive.review.id, before);
	assert.equal(await page.locator(".change-summary").count(), 0, "a local plan draft is not a workspace change");
	await expandWork(page);
	const path = page.locator('.execution-path[title="local://fixture-plan.md"]').first();
	await path.waitFor();
	if (await path.getAttribute("aria-expanded") === "false") await path.click();
	await page.locator('.execution-tool[data-tool-name="write"] .execution-input').filter({ hasText: "First draft" }).first().waitFor();
	await path.click();
	await plan.locator(".omp-plan-feedback").fill("ensure-tests");
	await plan.getByRole("button", { name: "Request changes" }).click();
	await plan.getByText("Include regression tests").waitFor();
	await page.setViewportSize({ width: 410, height: 820 });
	assert(await plan.evaluate(node => node.scrollWidth <= node.clientWidth + 1), "plan must fit the narrow viewport");
	assert.equal(await page.locator(".workspace-tasks-toggle").getAttribute("aria-expanded"), "false", "the plan draft does not open Tasks");
	await plan.getByRole("button", { name: "Approve and execute" }).click();
	const drawer = page.locator(".drawer-tasks.open");
	await drawer.locator(".omp-todo-list").getByText("Run regression checks", { exact: true }).waitFor();
	await drawer.locator(".fluid-drawer-close").click();
	await page.locator(".msg-assistant").filter({ hasText: "execution-complete" }).last().waitFor();
	await w.wait(() => !w.state.omp.interactive, "rebind");
	const approvals = w.sent.filter(m => m.type === "omp_interaction" && m.action.action === "execute");
	assert.equal(approvals.length, 1);
	assert(!w.sent.some(m => m.type === "omp_tui"));
}, { browser: true });

await offlineCase("native-ask-browser", async c => {
	let asked = false;
	c.reply = body => {
		if (!body.tools?.length) return "Form";
		if (asked) return planFixture(body);
		asked = true;
		return { name: "ask", input: { html: `<form>
			<p>确认本次变更范围。</p>
			<fieldset><legend>Review 范围</legend>
				<label><input type="radio" name="scope" value="all" checked>全部改动：检查所有工作区中的本地文件和计划文件</label>
				<label><input type="radio" name="scope" value="chat">聊天</label>
			</fieldset>
			<fieldset><legend>产出形式</legend>
				<label><input type="checkbox" name="format" value="report">报告</label>
				<label><input type="checkbox" name="format" value="list" checked>清单</label>
				<label><input type="checkbox" name="format" value="patch">补丁</label>
			</fieldset>
		</form>` } };
	};
	const w = await c.start({ settings, lang: "zh" });
	const { page } = c.browser;
	const card = page.locator(".omp-ask-card");
	const button = name => card.getByRole("button", { name, exact: true });
	const input = card.getByRole("textbox");
	const actions = () => w.sent.filter(m => m.type === "omp_interaction");
	const choose = async name => {
		const before = w.state.omp.interactive.panel.revision;
		await button(name).click();
		await w.wait(() => w.state.omp.interactive?.panel?.revision !== before, "answer to " + name);
		await page.locator('.omp-ask-card[aria-busy="false"]').waitFor();
	};
	await c.browser.submit("/plan first question");
	await card.waitFor();
	await card.getByText("已答 2/2").waitFor();
	assert.equal(await button("Review 范围").getAttribute("aria-current"), "step");
	assert.equal(await card.locator(".omp-ask-options").getByText("产出形式").count(), 0);
	assert.equal(await card.locator(".omp-ask-copy strong").innerText(), "全部改动");
	await choose("聊天");
	await choose("备注");
	await input.waitFor();
	assert(await input.evaluate(el => document.activeElement === el), "focus the new note");
	await input.fill("仅检查输入框");
	assert(await button("保存").isDisabled());
	await input.press("Enter");
	await button("应用").waitFor({ state: "detached" });
	await choose("保存");
	await card.getByText(/仅检查输入框/).waitFor();
	await page.setViewportSize({ width: 320, height: 600 });
	await choose("产出形式");
	assert.equal(await button("报告").getAttribute("aria-pressed"), "false");
	assert.equal(await button("清单").getAttribute("aria-pressed"), "true");
	await choose("报告");
	await choose("补丁");
	await choose("清单");
	const count = actions().length;
	await page.reload();
	await card.waitFor();
	assert.equal(actions().length, count, "restoring a native question must not replay decisions");
	assert.equal(await button("产出形式").getAttribute("aria-current"), "step");
	assert.equal(await button("报告").getAttribute("aria-pressed"), "true");
	assert.equal(await button("补丁").getAttribute("aria-pressed"), "true");
	assert.equal(await button("清单").getAttribute("aria-pressed"), "false");
	await choose("其他…");
	await input.waitFor();
	assert(await input.evaluate(el => document.activeElement === el), "focus the custom answer");
	await input.fill("草稿");
	assert(await button("提交").isDisabled());
	assert(await button("Review 范围").isDisabled());
	await input.press("Escape");
	assert.equal(await input.inputValue(), "");
	await input.fill("额外汇总");
	assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await choose("应用");
	assert.equal(actions().length, count + 2, "only explicit edits reach OMP");
	await button("提交").click();
	await page.locator(".omp-plan-card").waitFor();
	const answer = textOf(w.messages.find(m => m.role === "toolResult"));
	assert.deepEqual(JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)), { scope: "chat", format: ["report", "patch", "额外汇总"] });
	assert(answer.includes("仅检查输入框") && !answer.includes("草稿"));
	assert.equal(actions().length, count + 3);
}, { browser: true });

await offlineCase("native-workbench-browser", async c => {
	const w = await c.start({ settings });
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	const modal = page.locator(".omp-command-dialog");
	const enter = async cmd => { await input.fill(cmd); await input.press("Enter"); };
	for (const cmd of ["/local","/open","/hotkeys","/login","/resume"]) {
		await enter(cmd);
		await modal.waitFor();
		await page.keyboard.press("Escape");
		await modal.waitFor({ state: "detached" });
	}
	await enter("/debug");
	await page.locator(".slash-menu .slash-name").first().waitFor();
	assert.equal(await input.inputValue(), "/debug ");
	await enter("/record");
	assert.equal(await input.inputValue(), "/record");
	await input.fill("/exi");
	await input.press("Tab");
	assert.equal(await input.inputValue(), "/exi", "terminal-only choices leave the draft intact");
	await input.fill("/plugin:en");
	await input.press("Tab");
	assert.equal(await input.inputValue(), "/plugin:enable ");
	const dialogs = [];
	page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
	await enter("/session delete");
	await w.wait(() => dialogs.length, "session deletion confirmation");
	assert.equal(await input.inputValue(), "/session delete");
	assert(!w.sent.some(m => m.type === "delete_session"));
	await enter("/copy code");
	await w.wait(() => w.sent.some(m => m.type === "omp_last_assistant" && m.target === "code"), "copy code");
	await enter("/new");
	await w.wait(() => w.sent.some(m => m.type === "new_chat"), "new chat");
	assert(!w.sent.some(m => m.type === "prompt" || m.type === "omp_tui"));
}, { browser: true, noRequests: true });

await offlineCase("native-plan-tool-confirmation", async c => {
	let step = 0;
	c.reply = body => {
		if (!body.tools?.length || body.tools.some(t => t.name.endsWith("propose"))) return planFixture(body);
		if (step === 2) return "tool-review-complete";
		const path = step++ ? "approved.txt" : "denied.txt";
		return { name: "write", input: { path, content: "interactive fixture" } };
	};
	const w = await c.start({ settings: { ...settings, tools: { commands: false, approvalMode: "always-ask" } } });
	const { page } = c.browser;
	await c.browser.submit("/plan test tool decisions");
	await page.locator(".omp-plan-card").getByRole("button", { name: "Approve and execute" }).click();
	const panel = page.locator(".omp-action-card");
	await panel.getByText(/denied\.txt/).waitFor();
	assert(!existsSync(join(c.cwd, "denied.txt")));
	await panel.getByRole("button", { name: "Deny" }).click();
	await panel.getByText(/approved\.txt/).waitFor();
	await page.reload();
	await panel.getByText(/approved\.txt/).waitFor();
	assert(!existsSync(join(c.cwd, "approved.txt")), "neither plan approval nor reconnection authorizes a tool");
	await panel.getByRole("button", { name: "Details" }).click();
	await panel.getByRole("button", { name: "Less" }).waitFor();
	await panel.getByRole("button", { name: "Approve", exact: true }).click();
	await w.wait(() => !w.state.omp.interactive && w.messages.some(m => m.content.some(b => b.text === "tool-review-complete")), "tool consent and settlement");
	assert(!existsSync(join(c.cwd, "denied.txt")));
	assert.equal(readFileSync(join(c.cwd, "approved.txt"), "utf8").trim(), "interactive fixture");
	const files = page.locator(".change-summary-file");
	await files.filter({ hasText: "approved.txt" }).waitFor();
	assert.equal(await files.count(), 1, "only the approved workspace write belongs in Review");
	assert.equal(w.sent.filter(m => m.type === "omp_interaction" && m.action.kind === "control").length, 3);
}, { browser: true });

await offlineCase("native-plan-zh", async c => {
	c.reply = planFixture;
	const w = await c.start({ lang: "zh", cycleModels: true, settings });
	const { page } = c.browser;
	const picker = page.locator(".omp-mode-picker");
	const card = page.locator(".omp-plan-card");
	const button = name => card.getByRole("button", { name, exact: true });
	await picker.locator(".chip").click();
	const menu = picker.locator(".dd-menu");
	await menu.waitFor();
	for (const width of [320, 375, 460, 840, 1280, 375]) {
		await page.setViewportSize({ width, height: 812 });
		const box = await menu.boundingBox();
		assert(box && box.x >= 0 && box.x + box.width <= width + 1, "visible mode menu at " + width);
	}
	await picker.locator(".dd-item").filter({ hasText: /^Plan$/ }).click();
	await w.wait(() => w.state.omp.interactive?.modes.plan, "plan picker");
	await c.browser.submit("Plan a test fixture");
	await card.waitFor();
	await button("编辑计划").click();
	const edit = card.locator(".omp-plan-source");
	await edit.fill((await edit.inputValue()).replace("First draft", "First draft revised."));
	await button("应用修改").click();
	const quote = card.locator(".omp-plan-body p").filter({ hasText: "First draft revised." });
	await quote.waitFor();
	await quote.selectText();
	await quote.dispatchEvent("mouseup");
	await card.locator(".omp-plan-note").waitFor();
	await card.locator(".omp-plan-feedback").fill("ensure-tests");
	await button("添加批注").click();
	await button("要求修改").click();
	await card.getByText("Include regression tests").waitFor();
	await button("批准并执行").click();
	await w.wait(() => !w.state.omp.interactive && w.messages.some(m => m.content.some(b => b.text === "execution-complete")), "approved");
	assert(!w.sent.some(m => m.type === "omp_tui"));
}, { browser: true });
