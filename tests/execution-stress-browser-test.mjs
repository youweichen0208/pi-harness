// Deliberately synthetic: saturate the rendered lists and drive the actual
// controls without depending on the model's choice of tools or timing.
import assert from "node:assert/strict";
import { join } from "node:path";
import { expandWork } from "./lib/chat-actions.mjs";
import { openTaskPanel, leaveTaskPanel } from "./lib/open-task-panel.mjs";
import { openSessionControls } from "./lib/workbench-navigation.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

const user = { id: "start", role: "user", content: [{ type: "text", text: "Check the workbench and verify the release checklist." }] };
function pair(id, name, args, output, extra = {}) {
	return [
		{ id: "ask-" + id, role: "assistant", content: [{ type: "toolCall", id, name, argumentsText: JSON.stringify(args) }] },
		{ id: "reply-" + id, role: "toolResult", toolName: name, toolCallId: id, content: [{ type: "text", text: output }], ...extra },
	];
}

const layouts = [["web", 1500, "zh"], ["darwin", 980, "zh", "graphite"], ["web", 390, "en"], ["web", 320, "zh", "graphite"]];
await withSnapshotBrowser(layouts, async ({ page, base, width, lang, snapshot, emit, respond, sent, theme }) => {
	if (theme === "graphite") await page.evaluate(() => { document.documentElement.dataset.appearance = "dark"; });
	const row = id => page.locator(`.execution-tool[data-tool-call-id="${id}"]`);
	const evidence = async label => {
		const out = process.env.PI_UI_EVIDENCE_DIR;
		if (out) await page.screenshot({ path: join(out, `stress-${width}-${label}.png`) });
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label + " at " + width);
	};
	const status = (id, name, running) => emit({ type: "tool_status", conversationId: base.conversationId,
		toolCallId: id, toolName: name, running, isError: false });
	const waiting = page.locator(".waiting-label");
	snapshot({ messages: [user], isStreaming: true });
	await waiting.getByText("Thinking", { exact: true }).waitFor();
	const thought = { id: "think", role: "assistant", content: [{ type: "thinking", thinking: "",
		segmentId: "think:0", displaySummary: "Comparing task progress and file changes. ".repeat(1100) }] };
	snapshot({ messages: [user], streamingMessage: thought, isStreaming: true });
	const thinking = page.locator(".execution-thinking[data-live]");
	await thinking.locator(".execution-snippet").waitFor();
	assert.equal(await waiting.count(), 0);
	await evidence("thinking");
	await thinking.locator("button").first().click();
	await thinking.locator(".execution-reasoning").waitFor();
	await evidence("expanded");
	await thinking.locator("button").first().click();

	for (const [name, args, label] of [
		["embedded_browser", { action: "tabs" }, "Listing tabs"],
		["embedded_browser", { action: "read" }, "Reading page"],
		["desktop_window", { action: "view" }, "Viewing window"],
		["edit", { path: "src/Workbench.tsx" }, "Editing"],
		["bash", { command: "npm run typecheck" }, "Running"],
		["lsp", { action: "diagnostics", file: "src/Workbench.tsx" }, "Diagnosing"],
	]) {
		const id = label.replaceAll(" ", "");
		const [call] = pair(id, name, args, "");
		snapshot({ messages: [user, call], isStreaming: true });
		status(id, name, true);
		await row(id).locator(".execution-verb").getByText(label, { exact: true }).waitFor();
		assert.equal(await waiting.count(), 0);
		await evidence(id);
		status(id, name, false);
	}

	const log = "src/Workbench.tsx(13,5): error TS2322: Type 'string' is not assignable to type 'number'.\n" +
		"Build step completed\n".repeat(16000);
	const failure = pair("build", "bash", { command: "npm run typecheck" }, log, { isError: true, details: { exitCode: 2 } });
	snapshot({ messages: [user, ...failure], isStreaming: true });
	await waiting.getByText("Diagnosing", { exact: true }).waitFor();
	await evidence("diagnostics");
	const errors = Array.from({ length: 24 }, (_, i) => pair("repeat" + i, "goal", { op: "complete" },
		"Goal is already complete", { isError: true })).flat();
	snapshot({ messages: [user, ...errors], isStreaming: true });
	const earlier = page.locator(".execution-summary").filter({ hasText: "19 failed" });
	await earlier.waitFor();
	assert.equal(await page.locator(".execution-tool").count(), 5);
	await evidence("repeated");
	await earlier.click();
	await row("repeat0").waitFor();
	assert.equal(await page.locator(".execution-tool").count(), 24);
	const alternating = Array.from({ length: 10 }, (_, i) => [
		...pair("todo" + i, "todo", { op: "done" }, "Done"),
		...pair("goal" + i, "goal", { op: "complete" }, "Status: complete"),
	]).flat();
	snapshot({ messages: [user, ...alternating], isStreaming: true });
	const stop = page.locator(".waiting-repeat").getByRole("button", { name: "Stop", exact: true });
	await stop.waitFor();
	await evidence("goal-loop");
	respond("abort", () => snapshot({ messages: [user, ...alternating], isStreaming: false }));
	await stop.click();
	await stop.waitFor({ state: "detached" });
	assert.equal(sent.filter(m => m.type === "abort").length, 1);

	const tasks = Array.from({ length: 24 }, (_, i) => ({
		agent: "scout", name: (["Server", "Interface", "Desktop", "Release"][i] ?? "Workspace".repeat(12) + i) + "Scout",
		task: "# Target\nCheck " + "src/components/".repeat(20) + i + "\n# Acceptance\nValidate all " + (i + 1) + " examples.",
	}));
	const agents = tasks.map(({ name, task }, i) => ({ id: i === 1 ? name + "-2" : name, name: "scout", task, parentToolCallId: "batch",
		status: i % 3 ? "completed" : "running", durationMs: 3600000 + i * 60000 }));
	const jobs = agents.map(a => ({ id: a.id, type: "task", status: a.status, agentId: a.id }));
	const todos = Array.from({ length: 120 }, (_, i) => ({ phase: "Verification " + (1 + Math.floor(i / 8)),
		text: "Review " + "long-directory/".repeat(8) + i, status: i < 64 ? "completed" : i === 64 ? "in_progress" : "pending" }));
	const batch = pair("batch", "task", { context: "Check the release", tasks }, "Spawned 24 background agents", { agents, jobs });
	const otherJobs = Array.from({ length: 36 }, (_, i) => ({ id: "check-" + i, label: "Check release " + i,
		type: "bash", status: i % 4 ? "completed" : "running" }));
	const commands = pair("checks", "bash", { command: "npm test" }, "Running checks", { jobs: otherJobs });
	const messages = [user, ...commands, ...batch];
	snapshot({ messages, isStreaming: true }, { todos, agents, jobs: [...jobs, ...otherJobs] });
	// This live list opens above the conversation on narrow screens.
	if (width <= 900) {
		await page.locator(".drawer-tasks.open .fluid-drawer-close").click();
		await page.locator(".omp-activity").waitFor({ state: "hidden" });
	}
	const links = row("batch").locator(".tool-task-shortcut");
	await links.first().waitFor();
	assert.equal(await links.count(), 4);
	assert(await row("batch").locator(".execution-subject").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	const more = row("batch").locator(".tool-task-more");
	await more.click();
	assert.equal(await links.count(), 24);
	const renamed = links.filter({ has: page.locator('[data-agent-id="InterfaceScout-2"]') });
	assert.equal(await renamed.locator("strong").textContent(), "InterfaceScout-2");
	assert.equal(await renamed.locator('[data-job-id="InterfaceScout-2"]').count(), 1);
	assert.equal(await row("batch").locator(".execution-job").count(), 24, "no duplicate background job rows");
	assert(await links.evaluateAll(rows => rows.every(el => el.scrollWidth <= el.clientWidth + 1)));
	await more.click();
	assert.equal(await row("checks").locator(".execution-job").count(), 4);
	await row("checks").locator(".tool-task-more").click();
	assert.equal(await row("checks").locator(".execution-job").count(), 36);
	await row("checks").locator('[data-job-id="check-35"]').click();
	await page.locator(".activity-job:focus").filter({ hasText: "Check release 35" }).waitFor();
	await leaveTaskPanel(page);
	await row("checks").locator(".tool-task-more").click();
	await evidence("assignments");

	await openTaskPanel(page, lang);
	const panel = page.locator(".activity-panel:visible");
	const group = panel.locator('[data-section="agents"]');
	await group.locator(".agent-name").first().waitFor();
	assert.equal(await group.locator(".activity-child").count(), 4);
	assert.deepEqual(await group.locator(".activity-child").evaluateAll(rows => rows.map(el => el.dataset.agentId)),
		agents.filter(agent => agent.status === "running").slice(0, 4).map(agent => agent.id));
	await group.locator(".activity-all").press("Enter");
	assert.equal(await group.locator(".activity-child").count(), 24);
	await group.locator(".agent-toggle").first().click();
	await evidence("agents");
	const list = panel.locator(".activity-job");
	await list.first().waitFor();
	if (await list.count() === 60) await panel.locator('[data-section="jobs"] .activity-all').click();
	assert.equal(await list.count(), 4);
	assert(await list.evaluateAll(rows => rows.every(el => el.dataset.status === "running")));
	await panel.locator('[data-section="jobs"] .activity-all').click();
	assert.equal(await list.count(), 60);
	await list.first().locator("summary").click();
	await evidence("jobs");
	await panel.locator(".omp-todo-list li").first().waitFor();
	assert.equal(await panel.locator(".omp-todo-list li").count(), 4);
	assert.equal(await panel.locator(".omp-todo-list li[data-step=in_progress]").count(), 1);
	await panel.locator('[data-section="todos"] .activity-all').click();
	assert.equal(await panel.locator(".omp-todo-list li").count(), 120);
	await evidence("todos");
	await leaveTaskPanel(page);

	const objective = "Verify every example and include a reproducible log.\n".repeat(75);
	snapshot({ messages: [user] }, { goal: { status: "paused", objective, tokensUsed: 980000, tokenBudget: 1000000 } });
	const controls = await openSessionControls(page);
	await controls.locator('[data-control="goal"]').click();
	await controls.locator("progress[value='980000']").waitFor();
	assert(await controls.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await evidence("goal");
	await page.keyboard.press("Escape");

	respond("omp_activity", (message, reply) => {
		if (message.action === "transcript") reply({ type: "omp_subagent_transcript", subagentId: message.id,
			conversationId: message.conversationId, requestId: message.requestId, messages: [
				...pair("child-tabs", "embedded_browser", { action: "tabs" }, "One tab"),
				...pair("child-read", "embedded_browser", { action: "read", purpose: "Observe. ".repeat(300) }, "Ready"),
				...pair("child-check", "bash", { command: "npm test" }, "Tests passed"),
				{ id: "child", role: "assistant", content: [{ type: "text", text: "Verified by " + message.id }] },
			] });
	});
	async function verifyChild(root, name) {
		await root.getByText("Verified by ServerScout", { exact: true }).waitFor();
		await expandWork(root);
		assert.deepEqual(await root.locator(".execution-verb").allInnerTexts(), ["Listed tabs", "Read page", "Ran"]);
		assert(!(await root.innerText()).includes("Observe."));
		const command = root.locator('[data-tool-call-id="child-check"]');
		await command.locator(".execution-disclosure").click();
		await command.getByText("Tests passed", { exact: false }).first().waitFor();
		assert(await command.locator(".tool-heading strong").evaluate(el => el.textContent === "bash" && el.scrollWidth <= el.clientWidth + 1));
		assert.equal(await command.locator(".bash-output-label").innerText(), "Output · 1 line");
		assert(await root.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await evidence(name);
	}
	snapshot({ messages: [user, ...batch], isStreaming: true }, { agents, jobs });
	await openTaskPanel(page, lang);
	const server = group.locator('[data-agent-id="ServerScout"]');
	const toggle = server.locator(".agent-toggle");
	if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
	await server.getByRole("button", { name: lang === "zh" ? "查看记录" : "View transcript", exact: true }).click();
	await verifyChild(server.locator(".agent-transcript"), "child");
	await leaveTaskPanel(page);
	await links.first().locator(".execution-agent").click();
	await verifyChild(page.locator(".subagent-conversation:visible .subagent-feed"), "transcript");
	assert(!sent.some(m => m.type === "prompt"));
	console.log("PASS execution stress", width, lang);
});
