import assert from "node:assert/strict";
import { leaveTaskPanel, openTaskPanel } from "./lib/open-task-panel.mjs";
import { projectedOmp, shells, withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openSessionControls, openWorkbenchView } from "./lib/workbench-navigation.mjs";

await withSnapshotBrowser(shells, async ({ page, lang, snapshot, sent, respond, base, emit }) => {
	const panel = page.locator(".activity-panel:visible");
	const group = name => panel.locator('[data-section="' + name + '"]');
	const toggle = name => group(name).locator("h3 > button");
	const jump = panel.locator("header select");
	assert.equal(await page.locator(".activity-panel").isVisible(), false, "tasks start closed");
	assert.equal(sent.filter(m => m.type === "omp_activity").length, 0, "the passive dock never requests a refresh");
	await openWorkbenchView(page, "trace");
	const docked = await page.locator(".workspace-overview").isVisible();
	await panel.locator('[data-section="todos"]:focus').waitFor();
	const statusColor = async state => {
		const light = panel.locator('header [role="status"][data-state="' + state + '"]');
		assert.equal(await light.innerText(), "", "the task header shows only the status light");
		const title = await light.getAttribute("title");
		assert(title && title === await light.getAttribute("aria-label"), "hover and screen readers describe the same state");
		return light.evaluate(node => getComputedStyle(node, "::before").backgroundColor);
	};
	const idle = await statusColor("idle");
	const yellow = await panel.evaluate(node => {
		const swatch = document.createElement("span");
		swatch.style.color = "var(--yellow)";
		node.append(swatch);
		const color = getComputedStyle(swatch).color;
		swatch.remove();
		return color;
	});
	assert.equal(idle, yellow, "idle uses the theme's yellow indicator");
	assert.equal(await toggle("todos").getAttribute("aria-expanded"), "true");
	if (docked) {
		// The first task may be drafted while the OMP session is still starting.
		emit({ type: "snapshot", state: { ...base, omp: { ...projectedOmp(base), ready: false } } });
		respond("omp_set_todos", msg => snapshot({}, { todos: msg.phases.flatMap(phase =>
			phase.tasks.map(task => ({ phase: phase.name, text: task.content, status: task.status }))) }));
		const addTask = group("todos").locator(".activity-new-task");
		await addTask.press("Enter");
		const form = panel.locator(".omp-inline-form");
		const input = form.locator("input").first();
		await form.locator(".omp-note").waitFor();
		assert(await input.evaluate(el => el === document.activeElement), "the add action focuses the new task");
		await input.press("Escape");
		assert(await addTask.evaluate(el => el === document.activeElement), "dismissal restores the inline action");
		await addTask.press("Enter");
		await input.fill("First task");
		await input.press("Enter");
		assert.equal(sent.filter(m => m.type === "omp_set_todos").length, 0);
		assert.equal(await input.inputValue(), "First task");
		snapshot();
		await form.locator("button[type=submit]:enabled").waitFor();
		await input.press("Enter");
		await panel.getByText("First task", { exact: true }).waitFor();
		assert.equal(await panel.locator(".activity-new-task").count(), 1);
		assert(await addTask.isVisible());
		assert(await group("todos").evaluate(el => el === document.activeElement), "the first save keeps focus within the todo list");
		await panel.locator(".todo-details summary").press("Enter");
		await panel.locator(".todo-remove").press("Enter");
		await group("todos").locator(".activity-body > .omp-note").waitFor();
		assert(await group("todos").evaluate(el => el === document.activeElement));
	}
	assert.deepEqual(await panel.locator("[data-section]").evaluateAll(nodes => nodes.map(n => n.dataset.section)), ["todos", "agents", "jobs"]);
	assert.equal(await panel.locator('h3 > button[aria-expanded="true"]').count(), 3, "all three sections start open even without records");
	assert.equal(await panel.locator("textarea:visible, input:visible").count(), 0, "no unsolicited forms");
	await toggle("todos").click();
	assert.equal(await panel.locator('h3 > button[aria-expanded="true"]').count(), 2, "sections fold independently");
	await toggle("jobs").press("Space");
	assert.equal(await toggle("jobs").getAttribute("aria-expanded"), "false");
	if (docked) {
		assert.equal(await jump.count(), 0, "the sidebar does not have a jump menu");
		await toggle("jobs").press("Enter");
		assert(await group("jobs").evaluate(el => {
			const rect = el.getBoundingClientRect(), scroller = el.parentElement.getBoundingClientRect();
			return rect.top >= scroller.top - 1 && rect.bottom <= scroller.bottom + 1;
		}), "background tasks fit in the dock");
	} else {
		assert.deepEqual(await jump.locator("option").evaluateAll(opts => opts.map(o => o.value)), ["", "todos", "agents", "jobs"]);
		await jump.selectOption("jobs");
		await panel.locator('[data-section="jobs"]:focus').waitFor();
		assert.equal(await jump.inputValue(), "", "the drawer can jump to the same group again");
		assert(await panel.locator(".omp-activity").evaluate(el => el.scrollHeight <= el.clientHeight + 1), "idle controls fit in the drawer");
	}
	assert.equal(await toggle("jobs").getAttribute("aria-expanded"), "true");
	await leaveTaskPanel(page);

	const dialog = await openSessionControls(page);
	const tab = name => dialog.locator('[data-control="' + name + '"]');
	const side = dialog.locator('[data-section="questions"]');
	const handoff = dialog.locator('[data-section="session"] details').filter({ has: page.locator("input[maxlength='4000']") });
	await handoff.locator("summary").click();
	await handoff.locator("input").fill("Keep this handoff");
	await tab("questions").click();
	const draft = side.locator("textarea");
	await draft.fill("Only for the side question");
	const inject = side.getByRole("checkbox");
	await inject.check();
	await tab("goal").click();
	assert(await draft.isHidden());
	assert(await dialog.locator('[data-section="goal"]').isVisible());
	await tab("session").click();
	assert.equal(await handoff.locator("input").inputValue(), "Keep this handoff");
	assert.equal(sent.filter(m => m.type === "prompt" || m.type === "omp_activity" && m.action !== "refresh").length, 0);
	await page.keyboard.press("Escape");
	await dialog.waitFor({ state: "hidden" });

	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "Inspect files and run checks" }] }];
	snapshot({ messages, isStreaming: true });
	await openTaskPanel(page, lang);
	const empty = panel.getByText(lang === "zh" ? "暂无任务" : "No tasks to show", { exact: true });
	await empty.waitFor();
	const busy = await statusColor("busy");
	const green = await page.locator(".conn-dot.ok").first().evaluate(node => getComputedStyle(node).backgroundColor);
	assert.equal(busy, green, "running tasks use the connected indicator's green");
	assert.notEqual(busy, idle, "running tasks have a distinct status color");
	assert.equal(await panel.locator("header .activity-new-task").count(), 0);
	assert.equal(await group("session").count(), 0);
	const drawer = page.locator('.drawer-tasks.open[role=dialog]');
	assert.equal(await drawer.count(), docked ? 0 : 1);
	assert.equal(await page.locator(".drawer-right .activity-panel").count(), 0);
	if (!docked) {
		assert.equal(await drawer.getAttribute("aria-label"), lang === "zh" ? "任务" : "Tasks");
		assert.equal(await drawer.getByRole("button", { name: lang === "zh" ? "关闭" : "Close", exact: true }).count(), 1);
	}
	const todos = ["completed", "in_progress", "pending", "abandoned"].map((status, i) => ({ phase: "Review", text: "Check " + i, status }));
	const agent = { id: "agent-1", name: "Probe", task: "Collect evidence", status: "running" };
	snapshot({ messages, isStreaming: true }, { todos, pending: true, agents: [agent] });
	const waiting = lang === "zh" ? "正在等待后台任务" : "Waiting for background work";
	await panel.getByRole("status", { name: waiting, exact: true }).waitFor();
	assert.equal(await statusColor("busy"), green, "background work keeps the light green");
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
	await steer.click();
	const instruction = child.locator("textarea");
	await child.locator("textarea:focus").waitFor();
	assert.equal(await instruction.inputValue(), "", "steering must not inherit a side question");
	assert.equal(await child.locator("input[type=checkbox]").count(), 0);
	await instruction.fill("Only for this agent");
	const cancel = child.locator("form .activity-recipient button");
	await cancel.click();
	await steer.click();
	assert.equal(await instruction.inputValue(), "Only for this agent");
	await cancel.click();
	await toggle("agents").click();
	assert(await child.isHidden());
	assert.equal(await empty.count(), 0);
	assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	snapshot({ messages }, { todos, agents: [{ ...agent, status: "completed" }] });
	const settled = lang === "zh" ? "会话空闲" : "Session settled";
	await panel.getByRole("status", { name: settled, exact: true }).waitFor();
	assert.equal(await statusColor("idle"), idle, "settling restores the yellow indicator");
	assert(await child.isHidden(), "a live snapshot must respect a manual collapse");
	await toggle("agents").press("Enter");
	assert.equal(await toggle("agents").getAttribute("aria-expanded"), "true");
	await rowButton.getByText(lang === "zh" ? "已完成" : "Completed", { exact: true }).waitFor();
	assert.equal(await rowButton.getAttribute("aria-expanded"), "true", "status changes preserve the open inspector");
	assert.equal(await steer.count(), 0);
	assert(await child.isVisible());
	await leaveTaskPanel(page);
	await openSessionControls(page);
	await tab("questions").click();
	assert.equal(await draft.inputValue(), "Only for the side question");
	assert(await inject.isChecked());
	await page.keyboard.press("Escape");
	await dialog.waitFor({ state: "hidden" });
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
	const stateLabels = [child, panel.locator(".activity-job")];
	async function checkStatus(state, label) {
		await page.locator('.execution-tool[data-tool-state="' + state + '"]').waitFor();
		for (const node of stateLabels) await node.filter({ hasText: label }).waitFor({ state: "attached" });
		for (const row of [".execution-agent", ".execution-job"]) {
			await action.locator(row).filter({ hasText: state === "cancelled" ? "Cancelled" : "Interrupted" }).waitFor({ state: "attached" });
		}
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
	const scouts = ["scout-0", "reviewer-".repeat(12)].map(id => ({
		...agent, name: "scout", id, parentToolCallId: "T1", task,
	}));
	const jobs = [{ ...job, label: "BackendCore", agentId: scouts[0].id }];
	snapshot({ messages: [...messages, launched[1], { ...launched[2], agents: scouts, jobs }], isStreaming: true },
		{ agents: scouts, jobs, pending: true });
	await action.locator('[data-agent-id="' + scouts[1].id + '"]').waitFor();
	assert.equal(await action.locator(".tool-task-shortcut").count(), 2);
	assert.equal(await action.locator(".tool-task-shortcut:has([data-agent-id=scout-0]) [data-job-id=J1]").count(), 1);
	const rows = await action.locator(".execution-agent, .execution-job").evaluateAll(items => items.map(row => {
		const name = row.querySelector("strong");
		const text = name ?? row.querySelector("svg");
		return {
			name: name?.textContent, clipped: name && name.scrollWidth > name.clientWidth,
			height: row.clientHeight, line: parseFloat(getComputedStyle(row).lineHeight),
			textWidth: text.getBoundingClientRect().width, overflow: row.scrollWidth - row.clientWidth,
		};
	}));
	assert.equal(rows.length, 3);
	for (const row of rows) {
		assert(row.height > 0 && row.height < 2 * row.line, `Expected a single task line: ${JSON.stringify(row)}`);
		if (row.name) assert.equal(row.clipped, row.name !== "scout-0", "only unusually long agent names are ellipsized");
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
	assert.deepEqual(await firstRow.locator(".agent-transcript .msg-assistant .md > p").allTextContents(), ["Earlier reply", "Server checked"]);
	assert.deepEqual(await secondRow.locator(".agent-transcript .msg-assistant .md > p").allTextContents(), ["Tests checked"]);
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

	// Old servers report completed children without an async-result. Newer
	// snapshots can also identify the exact result consumed by wait.
	const launches = idsForPanel.map(id => ({ id, type: "task", status: "running" }));
	const batch = [...messages, launched[1], { ...launched[2], agents: assignments.map(a => ({ ...a, status: "pending" })), jobs: launches }];
	const completed = assignments.map((a, i) => ({ ...a, parentToolCallId: "T1", status: "completed", durationMs: 60000 + 1000 * i }));
	snapshot({ messages: batch }, { agents: completed });
	const background = group("jobs").locator(".activity-job");
	await background.locator(".job-name").filter({ hasText: "ServerScout" }).waitFor();
	assert.deepEqual(await background.locator(".job-name").allTextContents(), [...idsForPanel].reverse());
	assert.deepEqual(await background.evaluateAll(rows => rows.map(row => row.dataset.status)), idsForPanel.map(() => "completed"));
	assert(await background.evaluateAll(rows => rows.every(row => row.offsetHeight <= 44 && row.scrollWidth <= row.clientWidth + 1)));
	assert.equal(await group("jobs").locator(".activity-job[open]").count(), 0);
	if (await page.locator(".workspace-tasks").isVisible()) {
		// Elapsed times sit beneath the full agent name at the default dock width.
		await group("agents").locator('[data-status="completed"] .agent-time').first().waitFor();
		const cards = await agentRows.evaluateAll(rows => rows.map(row => {
			const title = row.querySelector(".agent-name");
			const time = row.querySelector(".agent-time");
			return { clipped: title.scrollWidth > title.clientWidth + 1, secondLine: time.offsetTop > title.offsetTop };
		}));
		assert(cards.every(card => !card.clipped && card.secondLine), JSON.stringify(cards));
	}
	const reports = launches.map((job, i) => ({ ...job, status: i === 0 ? "failed" : "completed", durationMs: 90000 + i * 1000 }));
	snapshot({ messages: [...batch,
		{ id: "poll", role: "assistant", content: [{ type: "toolCall", id: "W1", name: "wait", argumentsText: "{}" }] },
		{ id: "polled", role: "toolResult", toolName: "wait", toolCallId: "W1", jobs: reports, content: [{ type: "text", text: "Wait report" }] },
	] });
	const failed = group("jobs").locator('.activity-job[data-job-id="ServerScout"][data-status="failed"]');
	await failed.locator("summary").press("Enter");
	assert.equal(await failed.locator("summary small").innerText(), "1m 30s");
	assert.equal(await background.count(), 4);
	await failed.locator("button").click();
	await page.locator('[data-tool-call-id="W1"].change-card-flash').waitFor();
	assert.equal(await page.locator('[data-tool-call-id="W1"] .execution-job').count(), 0);
});
console.log("PASS OMP task panel, pending state, task transitions and Activity on web, desktop shells and narrow screens");
