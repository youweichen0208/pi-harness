import assert from "node:assert/strict";
import { leaveTaskPanel, openTaskPanel } from "./lib/open-task-panel.mjs";
import { shells, withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";

await withSnapshotBrowser(shells, async ({ page, lang, snapshot, sent, respond }) => {
	const panel = page.locator(".activity-panel:visible");
	const group = name => panel.locator('[data-section="' + name + '"]');
	const toggle = name => group(name).locator("h3 > button");
	const jump = panel.locator("header select");
	const docked = await page.locator(".workspace-splitter").isVisible();
	assert.equal(sent.filter(m => m.type === "omp_activity").length, 0, "the passive dock never requests a refresh");
	await openWorkbenchView(page, "trace");
	await panel.locator('[data-section="todos"]:focus').waitFor();
	assert.equal(await toggle("todos").getAttribute("aria-expanded"), "true");
	await toggle("todos").click();
	await jump.selectOption("session");
	await panel.locator('[data-section="session"]:focus').waitFor();
	assert.equal(await panel.locator('h3 > button[aria-expanded=true]').count(), 1);
	assert.equal(await toggle("session").getAttribute("aria-expanded"), "true");
	assert.equal(await panel.locator(".omp-note:visible, textarea:visible, input:visible").count(), 0, "no empty panels or forms on entry");
	if (docked) {
		assert(await group("session").evaluate(el => {
			const rect = el.getBoundingClientRect(), scroller = el.parentElement.getBoundingClientRect();
			return rect.top >= scroller.top - 1 && rect.bottom <= scroller.bottom + 1;
		}), "jump scrolls the session controls into the dock");
	} else assert(await panel.locator(".omp-activity").evaluate(el => el.scrollHeight <= el.clientHeight + 1), "idle controls fit in the drawer");
	await toggle("questions").press("Enter");
	const draft = group("questions").locator("textarea");
	await draft.fill("Keep this side question");
	await toggle("questions").press("Space");
	assert(await draft.isHidden());
	await jump.selectOption("questions");
	await panel.locator('[data-section="questions"]:focus').waitFor();
	assert.equal(await draft.inputValue(), "Keep this side question");
	await toggle("questions").click();
	await jump.selectOption("questions");
	await draft.waitFor();
	assert.equal(await jump.inputValue(), "", "jump can target the same group again");
	const handoff = group("session").locator("details").filter({ has: page.locator("input[maxlength='4000']") });
	await handoff.locator("summary").click();
	await handoff.locator("input").fill("Keep this handoff");
	await toggle("session").click();
	await jump.selectOption("session");
	await handoff.locator("input").waitFor();
	assert.equal(await handoff.locator("input").inputValue(), "Keep this handoff");
	assert.equal(sent.filter(m => m.type === "prompt" || m.type === "omp_activity" && m.action !== "refresh").length, 0);
	if (docked) {
		await toggle("questions").click();
		await toggle("session").click();
	}
	await leaveTaskPanel(page);
	if (docked) assert.equal(await draft.inputValue(), "Keep this side question", "a dock visit does not discard edits");

	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "Inspect files and run checks" }] }];
	snapshot({ messages, isStreaming: true });
	await openTaskPanel(page, lang);
	const empty = panel.getByText(lang === "zh" ? "暂无任务" : "No tasks to show", { exact: true });
	await empty.waitFor();
	assert.equal(await toggle("session").getAttribute("aria-expanded"), "false");
	const drawer = page.locator('.drawer-right.open[role=dialog]');
	if (await drawer.count()) {
		assert.equal(await drawer.getAttribute("aria-label"), lang === "zh" ? "任务" : "Tasks");
		assert.equal(await drawer.getByRole("button", { name: lang === "zh" ? "关闭" : "Close", exact: true }).count(), 1);
	}
	const todos = ["completed", "in_progress", "pending", "abandoned"].map((status, i) => ({ phase: "Review", text: "Check " + i, status }));
	const agent = { id: "agent-1", name: "Probe", task: "Collect evidence", status: "running" };
	snapshot({ messages, isStreaming: true }, { todos, pending: true, agents: [agent] });
	const waiting = lang === "zh" ? "正在等待后台任务" : "Waiting for background work";
	await panel.getByRole("status", { name: waiting, exact: true }).waitFor();
	assert.equal(await panel.getByRole("status").innerText(), docked ? (lang === "zh" ? "等待后台任务" : "Waiting") : waiting);
	assert.deepEqual(await panel.locator(".omp-todo-list li").evaluateAll(rows => rows.map(el => ({
		text: el.querySelector("span").innerText, status: el.dataset.step,
	}))), todos.map(({ text, status }) => ({ text, status })));
	assert.equal(await panel.locator(".omp-todo-list h4").innerText(), "Review");
	assert.equal(await panel.locator('[data-step="in_progress"] .step-check').getAttribute("title"), lang === "zh" ? "进行中" : "In progress");
	const child = panel.locator(".activity-child[data-agent-id=agent-1]").filter({ hasText: agent.name });
	const rowButton = child.locator(".agent-toggle");
	await rowButton.getByText("Collect evidence", { exact: true }).waitFor();
	await rowButton.getByText(lang === "zh" ? "正在运行" : "Running", { exact: true }).waitFor();
	assert.equal(await rowButton.getAttribute("aria-expanded"), "false");
	await rowButton.press("Enter");
	assert.equal(await rowButton.getAttribute("aria-expanded"), "true");
	const steer = child.getByRole("button", { name: lang === "zh" ? "发送指引" : "Steer agent" });
	assert(await steer.isVisible());
	await toggle("questions").click();
	await draft.fill("Only for the side question");
	const inject = group("questions").getByRole("checkbox");
	await inject.check();
	await toggle("questions").click();
	await steer.click();
	await group("questions").locator("textarea:focus").waitFor();
	assert.equal(await draft.inputValue(), "", "steering must not inherit a side question");
	assert.equal(await group("questions").locator("input[type=checkbox]").count(), 0);
	await draft.fill("Only for this agent");
	const cancel = group("questions").getByRole("button", { name: lang === "zh" ? "取消" : "Cancel", exact: true });
	await cancel.click();
	assert.equal(await draft.inputValue(), "Only for the side question");
	assert(await inject.isChecked());
	await steer.click();
	assert.equal(await draft.inputValue(), "Only for this agent");
	await cancel.click();
	await toggle("questions").click();
	await toggle("agents").click();
	assert(await child.isHidden());
	assert.equal(await empty.count(), 0);
	assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	snapshot({ messages }, { todos, agents: [{ ...agent, status: "completed" }] });
	const settled = lang === "zh" ? "会话空闲" : "Session settled";
	await panel.getByRole("status", { name: settled, exact: true }).waitFor();
	assert(await child.isHidden(), "a live snapshot must respect a manual collapse");
	await jump.selectOption("agents");
	await panel.locator('[data-section="agents"]:focus').waitFor();
	await rowButton.getByText(lang === "zh" ? "已完成" : "Completed", { exact: true }).waitFor();
	assert.equal(await rowButton.getAttribute("aria-expanded"), "true", "status changes preserve the open inspector");
	assert.equal(await panel.getByRole("status").innerText(), docked ? (lang === "zh" ? "空闲" : "Idle") : settled);
	assert.equal(await steer.count(), 0);
	assert(await child.isVisible());
	await leaveTaskPanel(page);
	snapshot({ messages });
	await openTaskPanel(page, lang);
	await empty.waitFor();
	assert.equal(await group("todos").getByRole("listitem").count(), 0);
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

	// Long descriptions must not squeeze a short name into a column of letters
	// or push the status and chevron onto separate lines on narrow screens.
	const task = "# Target " + "server/index.ts、server/protocol.ts、server/omp/transport.ts ".repeat(8);
	const scouts = ["scout", "reviewer-".repeat(12)].map((name, i) => ({
		...agent, name, id: "scout-" + i, parentToolCallId: "T1", task,
	}));
	const jobs = [{ ...job, label: "BackendCore", agentId: scouts[0].id }];
	snapshot({ messages: [...messages, launched[1], { ...launched[2], agents: scouts, jobs }], isStreaming: true },
		{ agents: scouts, jobs, pending: true });
	await action.locator("[data-agent-id=scout-1]").waitFor();
	const rows = await action.locator(".execution-agent, .execution-job").evaluateAll(items => items.map(row => {
		const name = row.querySelector("strong");
		const text = row.querySelector("span");
		return {
			name: name?.textContent, clipped: name && name.scrollWidth > name.clientWidth,
			height: row.clientHeight, line: parseFloat(getComputedStyle(text).lineHeight),
			textWidth: text.clientWidth, overflow: row.scrollWidth - row.clientWidth,
		};
	}));
	assert.equal(rows.length, 3);
	for (const row of rows) {
		assert(row.height > 0 && row.height < 2 * row.line, `Expected a single task line: ${JSON.stringify(row)}`);
		if (row.name) assert.equal(row.clipped, row.name !== "scout", "only unusually long agent names are ellipsized");
		assert(row.textWidth > 0 && row.overflow <= 1, JSON.stringify(row));
	}

	// Four tasks share the same role. Only their IDs distinguish them in the list.
	const idsForPanel = ["ServerScout", "TestQualityScout", "DesktopReleaseScout", "WebScout"];
	const assignments = idsForPanel.map((id, i) => ({
		...agent, id, name: "scout", task: "# Target\n" + ["server/", "tests/", "electron/", "web/src/"][i]
			+ "\n\n# Change\n" + "Check the responsible modules. ".repeat(30) + "\n# Acceptance\nInclude file names.",
	}));
	const events = [{ id: "ServerScout", name: "turn_start", at: Date.now() }, { id: "TestQualityScout", name: "tool_execution_start", detail: "read", at: Date.now() }];
	snapshot({ messages, isStreaming: true }, { agents: assignments, agentEvents: events });
	await jump.selectOption("agents");
	const agentRows = group("agents").locator(".activity-child");
	await agentRows.locator(".agent-name").filter({ hasText: "WebScout" }).waitFor();
	assert.deepEqual(await agentRows.locator(".agent-name").allTextContents(), idsForPanel);
	assert.deepEqual(await agentRows.locator(".agent-preview").allTextContents(), ["server/", "tests/", "electron/", "web/src/"]);
	assert.equal(await agentRows.locator(".agent-inspector:visible").count(), 0);
	assert(await agentRows.evaluateAll(items => items.every(row => row.clientHeight <= 70 && row.scrollWidth <= row.clientWidth + 1)));
	const secondRow = agentRows.nth(1);
	await secondRow.locator(".agent-toggle").press("Space");
	await secondRow.locator(".agent-assignment > summary").click();
	assert.equal(await secondRow.locator(".agent-assignment p").textContent(), assignments[1].task);
	await secondRow.locator(".agent-assignment > summary").click();
	await secondRow.locator(".agent-events > summary").click();
	await secondRow.locator(".agent-events li").first().waitFor();
	assert.equal(await secondRow.locator(".agent-events li").count(), 1);
	assert.equal(await secondRow.locator(".agent-events code").innerText(), "read");
	await secondRow.locator(".agent-events > summary").click();
	await secondRow.locator(".agent-toggle").click();
	assert.equal(await agentRows.locator(".agent-inspector:visible").count(), 0);
	assert(!sent.some(m => m.type === "omp_activity" && m.action !== "refresh"), "browsing an assignment never commands the agent");

	// Two open agents return their transcripts in reverse order. Paging one must
	// neither replace the other nor expand a long copy of the original task.
	const requests = [];
	const answer = text => ({ id: text, role: "assistant", content: [{ type: "text", text }] });
	respond("omp_activity", (msg, emit) => {
		if (msg.action !== "transcript") return;
		const reply = (request, messages, before) => emit({
			type: "omp_subagent_transcript", conversationId: request.conversationId,
			subagentId: request.id, requestId: request.requestId, messages, before,
		});
		if (msg.before !== undefined) {
			reply(msg, [answer("Earlier reply")]);
			return;
		}
		requests.push(msg);
		if (requests.length !== 2) return;
		reply(requests[1], [answer("Tests checked")]);
		reply({ ...requests[0], requestId: "stale" }, [answer("Stale reply")]);
		reply(requests[0], [{ id: "u", role: "user", content: [{ type: "text", text: assignments[0].task }] }, answer("Server checked")], 12);
	});
	const firstRow = agentRows.first();
	for (const row of [firstRow, secondRow]) {
		await row.locator(".agent-toggle").click();
		await row.getByRole("button", { name: lang === "zh" ? "查看记录" : "View transcript", exact: true }).click();
	}
	await firstRow.getByText("Server checked", { exact: true }).waitFor();
	await secondRow.getByText("Tests checked", { exact: true }).waitFor();
	assert.equal(await agentRows.getByText("Stale reply").count(), 0);
	assert(await firstRow.locator(".agent-context p").isHidden());
	await firstRow.locator(".agent-context > summary").click();
	assert.equal(await firstRow.locator(".agent-context p").textContent(), assignments[0].task);
	await firstRow.locator(".agent-context > summary").click();
	await firstRow.getByRole("button", { name: lang === "zh" ? "加载更早的消息" : "Load earlier messages" }).click();
	await firstRow.getByText("Earlier reply", { exact: true }).waitFor();
	assert.deepEqual(await firstRow.locator(".omp-subagent-msg > p").allTextContents(), ["Earlier reply", "Server checked"]);
	assert.deepEqual(await secondRow.locator(".omp-subagent-msg > p").allTextContents(), ["Tests checked"]);
	assert.deepEqual(sent.filter(m => m.type === "omp_activity" && m.action === "transcript").map(m => [m.id, m.before]),
		[["ServerScout", undefined], ["TestQualityScout", undefined], ["ServerScout", 12]]);

	// OMP sends the most recently updated agent first on each progress event.
	const changed = assignments.map((agent, i) => i ? agent : { ...agent, status: "completed", durationMs: 21000 });
	snapshot({ messages, isStreaming: true }, { agents: changed.reverse(), agentEvents: events });
	await group("agents").locator('article[data-status="completed"] .agent-time').waitFor();
	assert.deepEqual(await agentRows.locator(".agent-name").allTextContents(), idsForPanel);
	assert.equal(await firstRow.locator(".agent-time").innerText(), "21s");
	assert.equal(await toggle("agents").locator("small").innerText(), lang === "zh" ? "运行中 3/4" : "3/4 running");
	assert(await firstRow.getByText("Server checked").isVisible() && await secondRow.getByText("Tests checked").isVisible());
	assert.equal(await firstRow.locator(".agent-cancel").count(), 0);
	assert(await secondRow.locator(".agent-cancel").isVisible());
});
console.log("PASS OMP task panel, pending state, task transitions and Activity on web, desktop shells and narrow screens");
