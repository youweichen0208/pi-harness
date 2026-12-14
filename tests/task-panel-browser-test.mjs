import assert from "node:assert/strict";
import { openTaskPanel } from "./lib/open-task-panel.mjs";
import { shells, withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser(shells, async ({ page, lang, snapshot }) => {
	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "Inspect files and run checks" }] }];
	snapshot({ messages, isStreaming: true });
	await openTaskPanel(page, lang);
	const panel = page.locator(".activity-panel:visible");
	const empty = panel.getByText(lang === "zh" ? "暂无任务" : "No tasks to show", { exact: true });
	await empty.waitFor();
	const drawer = page.locator('.drawer-right.open[role=dialog]');
	if (await drawer.count()) {
		assert.equal(await drawer.getAttribute("aria-label"), lang === "zh" ? "任务" : "Tasks");
		assert.equal(await drawer.getByRole("button", { name: lang === "zh" ? "关闭" : "Close", exact: true }).count(), 1);
	}
	const todos = ["completed", "in_progress", "pending", "abandoned"].map((status, i) => ({ phase: "Review", text: "Check " + i, status }));
	const agent = { id: "agent-1", name: "Probe", task: "Collect evidence", status: "running" };
	snapshot({ messages, isStreaming: true }, { todos, pending: true, agents: [agent] });
	await panel.getByRole("status").filter({ hasText: lang === "zh" ? "正在等待后台任务" : "Waiting for background work" }).waitFor();
	assert.equal(await panel.getByRole("status").innerText(), lang === "zh" ? "正在等待后台任务" : "Waiting for background work");
	assert.deepEqual(await panel.locator(".omp-todo-list li").evaluateAll(rows => rows.map(el => ({
		text: el.querySelector("span").innerText, status: el.dataset.step,
	}))), todos.map(({ text, status }) => ({ text, status })));
	assert.equal(await panel.locator(".omp-todo-list h4").innerText(), "Review");
	assert.equal(await panel.locator('[data-step="in_progress"] .step-check').getAttribute("title"), lang === "zh" ? "进行中" : "In progress");
	const child = panel.locator(".activity-child[data-agent-id=agent-1]").filter({ hasText: agent.name });
	await child.getByText(lang === "zh" ? "Collect evidence (正在运行)" : "Collect evidence (Running)", { exact: true }).waitFor();
	const steer = child.getByRole("button", { name: lang === "zh" ? "发送指引" : "Steer agent" });
	assert(await steer.isVisible());
	assert.equal(await empty.count(), 0);
	assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	snapshot({ messages }, { todos, agents: [{ ...agent, status: "completed" }] });
	await child.getByText(lang === "zh" ? "Collect evidence (已完成)" : "Collect evidence (Completed)", { exact: true }).waitFor();
	assert.equal(await panel.getByRole("status").innerText(), lang === "zh" ? "会话空闲" : "Session settled");
	assert.equal(await steer.count(), 0);
	await panel.locator("header select").selectOption("agents");
	await panel.locator('[data-section="agents"]:focus').waitFor();
	assert(await child.isVisible());
	await page.keyboard.press("Escape");
	await page.locator(".omp-activity").waitFor({ state: "detached" });
	snapshot({ messages });
	await openTaskPanel(page, lang);
	await empty.waitFor();
	assert.equal(await panel.getByRole("listitem").count(), 0);
	const job = { id: "J1", type: "task", status: "running", agentId: agent.id };
	const launched = [...messages,
		{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "T1", name: "task" }] },
		{ id: "r", role: "toolResult", toolCallId: "T1", toolName: "task", content: [], jobs: [job],
			agents: [{ ...agent, parentToolCallId: "T1", status: "pending" }] },
	];
	const action = page.locator('.execution-tool[data-tool-call-id=T1]');
	const stateLabels = [child, panel.locator(".activity-job"), action.locator(".execution-agent"), action.locator(".execution-job")];
	async function checkStatus(state, label) {
		await page.locator('.execution-tool[data-tool-state="' + state + '"]').waitFor();
		for (const node of stateLabels) await node.filter({ hasText: label }).waitFor({ state: "attached" });
		assert.equal(await steer.count(), 0, "a saved launch does not enable live controls");
	}
	snapshot({ messages: launched });
	await checkStatus("interrupted", lang === "zh" ? "执行中断" : "Interrupted");
	const next = [...launched, { ...messages[0], id: "later", content: [{ type: "text", text: "Continue" }] }];
	snapshot({ messages: next, isStreaming: true });
	await page.locator('.msg-user').filter({ hasText: "Continue" }).waitFor({ state: "attached" });
	await checkStatus("interrupted", lang === "zh" ? "执行中断" : "Interrupted");
	snapshot({ messages: [...next, { id: "delivered", role: "custom", customType: "async-result", content: [], jobs: [{ ...job, status: "cancelled" }] }] });
	await checkStatus("cancelled", lang === "zh" ? "已取消" : "Cancelled");

	// get_subagents retains completed children. A new task can have the
	// same parent call ID while its own result has yet to arrive.
	const firstAgent = { ...agent, parentToolCallId: "T1", status: "completed" };
	const secondAgent = { ...agent, id: "agent-2", parentToolCallId: "T1", task: "Review evidence" };
	const batches = [...messages, launched[1], { ...launched[2], agents: [firstAgent], jobs: [] }, { ...launched[1], id: "b" }];
	const agents = [secondAgent, firstAgent];
	const first = action.and(page.locator('[data-msg-id="a"]'));
	const second = action.and(page.locator('[data-msg-id="b"]'));
	const ids = row => row.locator(".execution-agent").evaluateAll(items => items.map(item => item.dataset.agentId));
	snapshot({ messages: batches, isStreaming: true }, { agents });
	await second.locator("[data-agent-id=agent-2]").waitFor({ state: "attached" });
	assert.deepEqual(await ids(first), ["agent-1"]);
	assert.deepEqual(await ids(second), ["agent-2"]);
	snapshot({ messages: [...batches, { ...launched[2], id: "r2", jobs: [], agents: [{ ...secondAgent, status: "completed" }] }] },
		{ agents: [{ ...secondAgent, status: "completed" }, firstAgent] });
	await second.and(page.locator("[data-tool-state=success]")).waitFor({ state: "attached" });
	assert.deepEqual(await ids(first), ["agent-1"]);
	assert.deepEqual(await ids(second), ["agent-2"]);
});
console.log("PASS OMP task panel, pending state, task transitions and Activity on web, desktop shells and narrow screens");
