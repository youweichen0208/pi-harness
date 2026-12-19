import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { projectedPi, withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";
import { contrastRatios } from "./lib/contrast.mjs";
import { openPanelShortcut, openWorkbenchView } from "./lib/workbench-navigation.mjs";

await withSnapshotBrowser([["web", 1440, "en"], ["darwin", 1280, "zh", "graphite"]], async ({
	page, base, sent, respond, emit, pin, lang, width,
}) => {
	const card = page.locator(".workspace-overview");
	const group = name => card.locator('[data-group="' + name + '"]');
	const header = name => group(name).locator(".overview-heading");
	const artifacts = group("artifacts").locator(".overview-row");
	const fileCard = page.locator('.drawer-right [data-pane="files"]');
	const taskCard = card.locator('[data-pane="tasks"]');
	const files = fileCard.locator(".tree-root");
	const groups = taskCard.locator(".pane-overview");
	const back = taskCard.locator(".overview-back");
	const fileToggle = fileCard.locator(".pane-toggle");
	const taskTitle = taskCard.getByRole("heading", { level: 2, name: lang === "en" ? "Tasks" : "任务", exact: true });
	const showTasks = () => openPanelShortcut(page, "tasks");
	const showFiles = () => openPanelShortcut(page, "files");
	const showOverview = async () => {
		await showTasks();
		await back.click();
		await groups.waitFor();
	};
	assert(await card.isHidden() && await files.isHidden());
	await showTasks();
	await card.waitFor();
	await taskCard.locator(".activity-panel").waitFor();
	assert(await taskTitle.isVisible());
	assert.equal(await taskCard.locator(".pane-toggle").count(), 0);
	assert.equal(await taskCard.getAttribute("data-view"), "detail");
	assert.deepEqual(await taskCard.locator("[data-section]").evaluateAll(rows => rows.map(row => row.dataset.section)), ["todos", "agents", "jobs"]);
	assert.equal(await taskCard.locator('h3 > button[aria-expanded="true"]').count(), 3, "all task sections start expanded");
	assert.equal(await taskCard.locator("header select, .activity-jump").count(), 0, "no jump menu in the task header");
	// Even on a short window the empty workspace action and the last task row fit.
	const viewport = page.viewportSize();
	await page.locator(".workspace-directory").getByRole("button", { name: lang === "en" ? "New workspace" : "新建 Workspace", exact: true }).waitFor();
	for (const height of [viewport.height, 420]) {
		await page.setViewportSize({ ...viewport, height });
		const layout = await page.evaluate(() => {
			const rect = selector => document.querySelector(selector).getBoundingClientRect();
			const action = rect(".workspace-start-create");
			const directory = rect(".workspace-directory");
			const tasks = rect('[data-pane="tasks"]');
			const last = rect('[data-section="jobs"]');
			return {
				actionFits: action.top >= directory.top && action.bottom <= directory.bottom + 1,
				tasksFit: tasks.left > directory.right && last.bottom <= tasks.bottom,
				bottomGap: rect(".layout").bottom - tasks.bottom,
			};
		});
		assert(layout.actionFits && layout.tasksFit, "workspace action and tasks must not overlap or clip");
		assert.equal(layout.bottomGap, 16, "the task panel fits the right column");
	}
	await page.setViewportSize(viewport);
	await back.click();
	assert.deepEqual(await page.locator(".pane-toggle").allTextContents(), [lang === "en" ? "Files" : "文件"]);
	assert.equal(await page.locator('.drawer-right [data-pane="tasks"], .drawer-left [data-pane="files"], .right-panel-tabs').count(), 0);
	assert.equal(await page.locator('.layout > .workspace-pane-slot [data-pane="tasks"]').count(), 1);
	await showFiles();
	await files.waitFor();
	const rect = await fileCard.boundingBox();
	assert.equal(rect.width, Math.min(width / 4, 340) - 21);
	assert(rect.height >= (await page.locator(".drawer-right").boundingBox()).height - 30, "file tree fills the right column");
	assert.equal(Math.round(width - rect.x - rect.width), 12);
	await showOverview();
	assert.equal(await fileToggle.getAttribute("aria-expanded"), "true");
	assert.equal(await fileCard.locator(".pane-overview, .overview-back").count(), 0, "file tree opens directly");
	const nav = page.locator(".unified-nav");
	assert.deepEqual(await nav.locator("[data-nav-id]").evaluateAll(buttons => buttons.slice(0, 5).map(b => b.dataset.navId)),
		["chat", "knowledge", "plugins", "skills", "playground"]);
	const settings = nav.locator(".nav-settings");
	assert.equal(await nav.locator(".workspace-files-toggle, .workspace-tasks-toggle").count(), 2);
	assert.equal(await page.locator(".drawer-left .topbar-more, #sidebar-settings-slot, .sidebar-footer").count(), 0);
	assert.equal(await settings.getAttribute("title"), lang === "en" ? "Settings" : "设置");
	assert(await settings.evaluate(el => el.getBoundingClientRect().right >= el.closest("nav").getBoundingClientRect().right - 1));
	assert(await groups.isVisible());
	assert.equal(await taskCard.getAttribute("data-view"), "overview");
	assert(await taskCard.locator(".activity-panel").isHidden());
	assert(sent.filter(m => m.type === "pi_activity").every(m => m.action === "refresh"), "explicit visits only refresh");
	// The compact card has no extra title, overflow trigger, or duplicate navigation.
	assert.equal(await groups.locator(".workspace-pane-title, .overview-task-actions, .overview-shortcuts").count(), 0);
	assert.deepEqual(await groups.locator(":scope > *").evaluateAll(nodes => nodes.map(node => node.dataset.group)),
		["agents", "jobs", "artifacts"]);
	assert.deepEqual(await groups.locator(".overview-heading").allTextContents(), lang === "en"
		? ["Subagents0", "Background Tasks0", "Artifacts0"] : ["子代理0", "后台任务0", "产物0"]);
	const emptyHeight = (await taskCard.boundingBox()).height;
	const headingHeight = await groups.locator(".overview-heading").evaluateAll(rows =>
		rows.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0));
	assert(Math.abs(emptyHeight - headingHeight) <= 5, "the empty card fits three rows and the separators");
	assert(!(await fileCard.locator("[data-group]").count()));
	assert.deepEqual(await card.locator(".overview-count").allTextContents(), ["0", "0", "0"]);
	assert.equal(await card.locator(".change-counts").count(), 0);
	assert.equal(await page.locator(".workspace-splitter").isVisible(), false);
	assert.equal(sent.some(m => m.type === "terminal_create"), false);

	const docs = ["walkthrough.md", "guide.md", "notes.txt", "reference.md", "intro.md"];
	for (const path of [...docs, "release-notes.md"]) {
		await writeFile(join(base.cwd, path), "# Highlights\n\n" + (path === "release-notes.md" ? "Project document" : path));
	}
	const jobs = Array.from({ length: 7 }, (_, n) => ({ id: "build-" + n, label: "Compile " + n, type: "bash", status: "completed" }));
	const agents = ["Build", "Review"].map(id => ({ id, name: "scout", status: "completed", task: "Check the release." }));
	const edits = docs.map((path, n) => ({ type: "toolCall", name: "write", id: "file-" + n, argumentsText: JSON.stringify({ path, content: "# " + path + "\n" }) }));
	const messages = [
		{ role: "user", id: "u0", content: [{ type: "text", text: "Create documents" }] },
		{ role: "assistant", id: "docs", content: edits },
		...edits.map(tool => ({ role: "toolResult", toolName: tool.name, id: "result-" + tool.id, toolCallId: tool.id, content: [] })),
		{ role: "user", id: "u1", content: [{ type: "text", text: "Draft notes" }] },
		{ role: "assistant", id: "a1", content: [{ type: "toolCall", name: "edit", id: "e1", argumentsText: '{"path":"release-notes.md"}' }] },
		{ role: "toolResult", id: "result", toolCallId: "e1", toolName: "edit", content: [], details: { diff: "-1 old\n+1 Highlights\n+2 Project document" }, jobs },
		{ role: "user", id: "u2", content: [{ type: "text", text: "Thanks" }] },
	];
	let rev = base.rev + 1;
	const show = (state, interactive) => emit({ type: "snapshot", state: {
		...base, rev: ++rev, sessionFile: "fixture.jsonl", messages, isStreaming: false,
		...projectedPi(base, { agents }), plan: interactive, ...state,
	} });
	show();
	await group("artifacts").locator(".overview-count", { hasText: "6" }).waitFor();
	assert.deepEqual(await card.locator(".overview-count").allTextContents(), ["2", "7", "6"]);
	assert.equal(await groups.locator(".change-counts").count(), 0, "change counts stay in the file menu");
	assert.equal(await header("agents").getAttribute("aria-expanded"), "true");
	assert.equal(await header("artifacts").getAttribute("aria-expanded"), "true");
	assert.equal(await group("agents").locator('svg[data-status="completed"]').count(), 2);
	assert.equal(await group("agents").locator(".overview-name").first().textContent(), "Build");
	assert.equal(await group("agents").getByRole("button", { name: /Build.*(Completed|已完成)/ }).count(), 1);
	assert.equal(await header("jobs").getAttribute("aria-expanded"), "false");
	assert.equal(await artifacts.count(), 4);
	const taskRect = await taskCard.boundingBox();
	const chat = await page.locator(".messages").boundingBox();
	assert(taskRect.x >= chat.x + chat.width - 1, "tasks sit to the right of the chat");
	assert.equal(taskRect.width, rect.width, "tasks and files share a width");
	assert(await files.isHidden());
	for (const selector of [".overview-row", ".overview-heading", ".overview-count", ".overview-all"]) {
		for (const check of await contrastRatios(page, ".workspace-overview " + selector)) {
			assert(check.ratio >= 4.5, selector + " " + JSON.stringify(check));
		}
	}

	await showFiles();
	await fileCard.locator(".tree-controls > button").click();
	assert.equal(await fileCard.locator(".tree-review .change-counts").textContent(), "+2−1");
	await fileCard.locator(".tree-review").click();
	assert.equal(await page.locator(".changes-turn select").inputValue(), "u1");
	await page.locator(".changes-toolbar > button").last().click();
	await showOverview();
	await group("artifacts").locator(".overview-count", { hasText: "6" }).waitFor();
	// The two views share one column and keep independent disclosure state.
	await header("agents").press("Enter");
	assert.equal(await header("agents").getAttribute("aria-expanded"), "false");
	assert(await files.isHidden() && await group("agents").locator(".overview-row").first().isHidden());
	assert(await artifacts.first().isVisible(), "collapsing the agents leaves artifacts in view");
	await header("agents").press("Space");
	await group("agents").locator(".overview-row").first().waitFor();
	await showFiles();
	await fileCard.locator(".tree-root:focus").waitFor();
	assert(await groups.isHidden() && await page.locator(".activity-panel").isHidden());
	assert.equal(await fileToggle.getAttribute("aria-expanded"), "true");
	assert.equal(await taskCard.getAttribute("data-view"), "overview");
	assert.deepEqual(await fileCard.boundingBox(), rect);
	await files.click();
	await showTasks();
	await taskCard.locator('[data-section="todos"]:focus').waitFor();
	assert(await files.isHidden());
	await taskCard.locator(".activity-new-task").click();
	const draft = taskCard.locator('input[maxlength="2000"]');
	await draft.fill("Keep this draft");
	await taskTitle.click();
	assert(await draft.isVisible() && await files.isHidden());
	assert.equal(await page.locator(".workspace-splitter").count(), 0);
	await back.click();
	assert(await draft.isHidden() && await groups.isVisible());
	await openPanelShortcut(page, "tasks");
	await draft.waitFor();
	assert.equal(await draft.inputValue(), "Keep this draft");
	await showFiles();
	assert(await draft.isHidden() && await files.isVisible());
	await fileToggle.click();
	assert(await files.isHidden());
	await fileToggle.click();
	await files.waitFor();
	assert.equal(await fileCard.getByRole("treeitem", { includeHidden: true }).first().getAttribute("aria-expanded"), "false");
	assert.equal(await fileCard.locator(".overview-back").count(), 0);
	await showTasks();
	assert.equal(await draft.inputValue(), "Keep this draft");
	assert.equal(await taskCard.getAttribute("data-view"), "detail");
	await back.click();
	await group("agents").locator(".overview-heading:focus").waitFor();
	assert(await files.isHidden());
	await group("agents").getByText("Review", { exact: true }).click();
	const agentTab = page.getByRole("tab", { name: "Review", exact: true });
	await agentTab.waitFor();
	assert.equal(await agentTab.getAttribute("aria-selected"), "true");
	assert.equal(await taskCard.getAttribute("data-view"), "overview");
	assert(await files.isHidden() && await groups.isHidden());
	await agentTab.press("Escape");
	await groups.waitFor();
	assert(await files.isHidden());
	assert.equal(await fileCard.getByRole("treeitem", { includeHidden: true }).first().getAttribute("aria-expanded"), "false");
	await group("agents").locator(".overview-row:focus").waitFor();
	await header("jobs").press("Enter");
	await group("jobs").getByText("Compile 6").click();
	await page.locator('.activity-job[data-job-key="result:build-6"]:focus').waitFor();
	await back.click();
	await group("jobs").locator(".overview-row:focus", { hasText: "Compile 6" }).waitFor();
	await header("jobs").click();
	await header("agents").click();

	await groups.locator(".overview-list").click();
	await taskCard.locator('[data-section="todos"]:focus').waitFor();
	const agentToggle = taskCard.locator('[data-section="agents"] h3 button');
	await agentToggle.press("Enter");
	assert.equal(await agentToggle.getAttribute("aria-expanded"), "false");
	await agentToggle.press("Space");
	assert.equal(await agentToggle.getAttribute("aria-expanded"), "true");
	await back.click();
	const plugins = nav.locator("[data-nav-id=plugins]");
	const pluginMenu = page.locator('[data-resource="plugins"]');
	await openWorkbenchView(page, "plugins");
	await pluginMenu.waitFor();
	assert.equal(await plugins.getAttribute("aria-expanded"), "true");
	assert.equal(await pluginMenu.locator(".resource-footer button").textContent(), lang === "en" ? "Reload plugins" : "重新加载插件");
	await page.keyboard.press("Escape");
	assert(await nav.locator(".nav-more:focus").isVisible(), "Escape restores the plugins launcher");
	const picker = page.locator('[data-resource="skills"]');
	const search = picker.locator("input");
	const input = page.locator(".inputbar textarea.chat-prompt-field");
	const commands = [
		{ name: "skill:release", description: "Prepare release notes", source: "skill" },
		{ name: "ship", canonical: "skill:release", source: "skill" },
		{ name: "proofread", description: "Check spelling", source: "skill" },
		{ name: "skill:not-a-skill", source: "extension" },
	];
	// Keep late startup catalogs from overriding the controlled Skills list.
	pin({ type: "slash_commands", commands: [] });
	show({ ...projectedPi(base, { agents }), runtime: { ...base.runtime, ready: false } });
	await input.fill("Keep my draft\nand line breaks");
	await openWorkbenchView(page, "skills");
	await picker.locator('[role="status"]').waitFor();
	assert.equal(await picker.locator(".resource-heading span").count(), 0, "do not report zero skills while connecting");
	show();
	pin({ type: "slash_commands", commands });
	await search.waitFor();
	assert(await search.evaluate(el => el === document.activeElement));
	assert.deepEqual(await picker.locator(".resource-row strong").allTextContents(), ["proofread", "release"]);
	await search.fill("no match");
	assert.equal(await picker.locator(".resource-row").count(), 0);
	await search.fill("SPELLING");
	await search.press("ArrowDown");
	await picker.locator('[data-command="proofread"]:focus').waitFor();
	await page.keyboard.press("Enter");
	await picker.waitFor({ state: "detached" });
	assert.equal(await input.inputValue(), "/proofread Keep my draft\nand line breaks");
	assert(await input.evaluate(el => document.activeElement === el));
	await openWorkbenchView(page, "skills");
	await search.fill("relea");
	await search.press("Enter");
	assert.equal(await input.inputValue(), "/skill:release Keep my draft\nand line breaks");
	assert(!sent.some(m => m.type === "prompt"), "a skill must not submit the draft");
	await input.fill("/login");
	await openWorkbenchView(page, "skills");
	await picker.locator('[data-command="proofread"]').click();
	assert.equal(await input.inputValue(), "/login", "do not prefix a private command");
	await input.fill("");
	await openWorkbenchView(page, "skills");
	await search.waitFor();
	pin({ type: "slash_commands", commands: [] });
	await picker.locator("p").waitFor();
	assert.equal(await picker.locator(".resource-row").count(), 0, "clear already-open list on reload");
	await page.keyboard.press("Escape");
	assert(await nav.locator(".nav-more:focus").isVisible(), "Escape restores the skills launcher");
	await openWorkbenchView(page, "skills");
	await picker.waitFor();
	await page.keyboard.press("Tab");
	assert(await picker.locator(".tool-panel-hide").evaluate(el => document.activeElement === el));
	await page.keyboard.press("Escape");
	await picker.waitFor({ state: "detached" });

	await showOverview();
	await group("artifacts").locator(".overview-all").click();
	assert.equal(await artifacts.count(), 6);
	await artifacts.filter({ hasText: "Walkthrough" }).click();
	await page.locator(".wiki-document-dialog[open] .fp-rich-document", { hasText: "walkthrough.md" }).waitFor();
	await page.keyboard.press("Escape");
	await page.locator(".wiki-document-dialog[open]").waitFor({ state: "detached" });
	await artifacts.filter({ hasText: "Release Notes" }).click();
	await page.locator(".wiki-document-dialog[open] .fp-rich-document", { hasText: "Project document" }).waitFor();
	await page.keyboard.press("Escape");
	await page.locator(".wiki-document-dialog[open]").waitFor({ state: "detached" });

	// The visible plan is the review target and must not appear twice.
	show({}, { generation: "test", phase: "ready", modes: { plan: "active" }, review: {
		id: "plan-1", revision: 1, title: "Implement picker", text: "## Details\nUse a picker.",
		editable: true, commentable: true, comments: [], options: [{ id: "execute", label: "Execute", disabled: false }],
	} });
	await artifacts.filter({ hasText: "Implement picker" }).click();
	await page.locator(".pi-plan-body:focus").waitFor();
	assert.equal(await artifacts.count(), 7);
	assert.equal(sent.some(m => m.type === "pi_interaction" || m.type === "prompt"), false);
	show();
	await page.locator(".pi-plan-card").waitFor({ state: "detached" });

	await page.setViewportSize({ width: 960, height: 420 });
	await card.waitFor();
	await header("jobs").click();
	await group("jobs").locator(".overview-all").click();
	assert.equal(await group("jobs").locator(".overview-row").count(), 7);
	assert(await groups.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight > el.clientHeight));
	const handle = page.locator(".resize-right");
	for (let i = 0; i < 5; i++) await handle.press("ArrowRight");
	assert.equal((await taskCard.boundingBox()).width, 159, "respects the minimum panel width");
	assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "narrow overview cannot scroll sideways");
	await showTasks();
	await taskCard.locator(".activity-panel").waitFor();
	const directory = await page.locator(".workspace-directory").boundingBox();
	assert(directory.height >= 60 && (await taskCard.boundingBox()).x > directory.x + directory.width,
		"the project list remains usable in a short desktop window");
	assert((await taskCard.locator(".pi-activity").boundingBox()).height > 50);
	const fits = el => el.scrollWidth <= el.clientWidth + 1;
	assert(await taskCard.locator(".activity-panel > header").evaluate(fits), "task toolbar fits");
	await showFiles();
	assert.equal((await fileCard.boundingBox()).width, 159, "files use the same width");
	assert(await fileCard.locator(".panel-title").evaluate(fits), "file toolbar fits");
	await fileCard.locator(".tree-controls > button").click();
	const fileMenu = fileCard.locator(".tree-controls-menu");
	assert(await fileMenu.evaluate(el => {
		const panel = el.closest(".workspace-card").getBoundingClientRect(), menu = el.getBoundingClientRect();
		return menu.x >= panel.x && menu.bottom <= panel.bottom && el.scrollWidth <= el.clientWidth + 1;
	}), "file actions stay within the narrowest file pane");
	await fileMenu.locator(".tree-review").press("Escape");
	assert(await fileCard.locator(".tree-controls > button").evaluate(button => button === document.activeElement));
	await handle.dblclick();
	await page.locator(".workspace-files-toggle").click();
	await page.setViewportSize({ width: 900, height: 720 });
	await card.waitFor({ state: "detached" });
	await page.locator(".workspace-files-toggle").click();
	await page.locator(".drawer-right.open [role=tree]").waitFor();
	assert.equal(await page.locator(".drawer-right [role=tab], .drawer-right .activity-panel").count(), 0);
	await page.keyboard.press("Escape");
	await page.setViewportSize({ width: 320, height: 680 });
	pin({ type: "slash_commands", commands });
	await openWorkbenchView(page, "skills");
	await search.waitFor();
	const popover = await picker.boundingBox();
	assert(popover.x >= 0 && popover.x + popover.width <= 320 && popover.y + popover.height <= 680);
	await page.keyboard.press("Escape");
	assert(await nav.locator(".nav-more").evaluate(el => document.activeElement === el), "Escape returns to More");
	await page.setViewportSize({ width, height: 900 });
	await showOverview();
	// Let the workspace lookup finish before replacing both response handlers.
	await group("artifacts").locator(".overview-count", { hasText: "6" }).waitFor();
	// Verify batching, then race a delayed response against a session switch.
	const requests = [];
	respond("check_conversation_files", (msg, reply) => {
		requests.push(msg);
		assert(msg.paths.length <= 64);
		reply({ type: "conversation_files_checked", reqId: msg.reqId, cwd: msg.cwd, paths: msg.paths });
	});
	const calls = Array.from({ length: 65 }, (_, i) => ({ type: "toolCall", id: "w" + i, name: "write",
		argumentsText: JSON.stringify({ path: "docs/report-" + i + ".md", content: "Result" }) }));
	show({ sessionId: "many", messages: [messages[0], { id: "writes", role: "assistant", content: calls },
		...calls.map(call => ({ id: "result-" + call.id, role: "toolResult", toolCallId: call.id, content: [] }))] });
	await group("artifacts").locator(".overview-count", { hasText: "65" }).waitFor();
	assert.deepEqual(requests.map(r => r.paths.length), [64, 1]);
	const delayed = Promise.withResolvers();
	respond("check_conversation_files", msg => delayed.resolve(msg));
	show({ sessionId: "slow" });
	const stale = await delayed.promise;
	show({ sessionId: "next", messages: [], sessionFile: undefined });
	await group("artifacts").locator(".overview-count", { hasText: "0" }).waitFor();
	emit({ type: "conversation_files_checked", reqId: stale.reqId, cwd: stale.cwd, paths: stale.paths });
	await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	assert.equal(await artifacts.count(), 0, "late results from a previous session must not repopulate the overview");
	respond("check_conversation_files", (msg, reply) => reply({ type: "conversation_files_checked", reqId: msg.reqId, cwd: msg.cwd, paths: msg.paths }));
	show({ sessionId: "resumed", isStreaming: true });
	await group("artifacts").locator(".overview-count", { hasText: "6" }).waitFor();
	await artifacts.filter({ hasText: "Release Notes" }).waitFor();
	const created = Promise.withResolvers();
	respond("terminal_create", msg => created.resolve(msg));
	await openWorkbenchView(page, "terminal");
	await page.locator('[data-nav-id="terminal"][aria-expanded="true"]').waitFor();
	await page.locator(".term-xterm:not(.hidden) .xterm").waitFor();
	const timer = setTimeout(() => created.reject(Error("Terminal request not received")), 5000);
	try { assert.equal((await created.promise).workspaceId, base.workspaceId); }
	finally { clearTimeout(timer); }
	assert.equal(sent.filter(m => m.type === "terminal_create").length, 1);
	await openWorkbenchView(page, "skills");
	await picker.locator('[data-command="skill:release"]').click();
	await nav.locator('[data-nav-id="chat"][aria-current="page"]').waitFor();
	await page.locator(".inputbar textarea.chat-prompt-field:focus").waitFor();
	assert.equal(await input.inputValue(), "/skill:release ");
	assert(!sent.some(m => m.type === "prompt"));
});
console.log("PASS three task groups, file menu review, task navigation, scoped artifacts, plugins, skills, menus and terminal");
