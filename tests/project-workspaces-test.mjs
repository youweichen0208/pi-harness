import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
import { openPanelShortcut, openWorkbenchView } from "./lib/workbench-navigation.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync, mkdtempSync, mkdirSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import WebSocket from "ws";
import { testEnv } from "./lib/test-env.mjs";

const base = realpathSync(mkdtempSync(join(tmpdir(), "pi-workspace-groups-")));
const projects = ["project-a", "project-b"].map((name) => join(base, name));
for (const path of projects) mkdirSync(path);
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
assert(port >= 8900);
const env = { ...testEnv(), PORT: String(port), PI_WEB_CWD: projects[0], ...profileEnv(join(base, "data")), PI_WEB_TOKEN: "" };
const server = spawn(process.execPath, ["dist/server/index.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (data) => { logs += data; });
server.stderr.on("data", (data) => { logs += data; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sockets = [];
let browser;
async function checkEmptySidebar(page, label) {
	const create = page.locator(".workspace-start-create");
	const folder = page.locator(".workspace-chat-directory");
	const hint = page.locator(".workspace-start-hint");
	await folder.waitFor();
	assert.equal(await create.innerText(), label);
	assert.equal(await page.locator(".compact-navigation .workspace-new-chat, .compact-navigation .workspace-add-project").count(), 0);
	assert.equal(await create.evaluate(button => getComputedStyle(button).backgroundColor), "rgba(0, 0, 0, 0)");
	if (label === "新建 Workspace") {
		await hint.waitFor();
		assert.equal(await create.getAttribute("aria-describedby"), await hint.getAttribute("id"));
		const buttonBox = await create.boundingBox();
		assert((await hint.boundingBox()).y >= buttonBox.y + buttonBox.height, "workspace guidance follows the create button");
		assert((await folder.boundingBox()).y >= buttonBox.y + buttonBox.height, "the current folder appears below New workspace");
	} else {
		assert.equal(await hint.count(), 0, "workspace guidance disappears once the workspace exists");
		assert(await create.getAttribute("title"));
	}
}
async function client(id) {
	const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(socket);
	const messages = [];
	socket.on("message", (raw) => messages.push(JSON.parse(raw)));
	await new Promise((r, reject) => { socket.once("open", r); socket.once("error", reject); });
	const send = (message) => socket.send(JSON.stringify(message));
	const wait = async (test) => {
		for (let i = 0; i < 500; i++) { const message = messages.find(test); if (message) return message; await sleep(20); }
		throw new Error(`Message timeout: ${messages.slice(-5).map((m) => m.type)}\n${logs.slice(-2000)}`);
	};
	send({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: id }); await wait((m) => m.type === "snapshot");
	send({ type: "list_project_workspaces" }); await wait((m) => m.type === "project_workspaces");
	return { send, wait, messages };
}
try {
	for (let i = 0; i < 150; i++) {
		try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch {}
		if (i === 149 || server.exitCode !== null) throw new Error(logs);
		await sleep(100);
	}
	if (process.argv.includes("--browser")) {
		const { chromium } = await import("playwright-core");
		const { CHROME_PATH } = await import("./lib/chrome.mjs");
		browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
		const first = await browser.newPage();
		await first.addInitScript(() => localStorage.setItem("pi-harness:project-workspace", "deleted-workspace"));
		await first.goto(`http://127.0.0.1:${port}`);
		await first.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
		await checkEmptySidebar(first, "新建 Workspace");
		await first.getByRole("button", { name: "新建 Workspace", exact: true }).first().click();
		await first.getByRole("dialog", { name: "新建 Workspace" }).getByRole("textbox").waitFor();
		await first.getByRole("button", { name: "取消", exact: true }).click();
		assert.equal(await first.locator(".workspace-switcher, .workspace-onboarding").count(), 0);
		assert.equal(await first.locator(".project-item, .session-item").count(), 0);

		await first.screenshot({path: join(tmpdir(), "pi-workspace-first-start.png")});
		await first.close();
	}
	const a = await client("workspace-test-a");
	const b = await client("workspace-test-b");
	a.send({ type: "project_workspace_action", requestId: "create", revision: 0, action: { kind: "create", name: "Work" } });
	const created = await a.wait((m) => m.type === "project_workspace_result" && m.requestId === "create");
	assert.equal(created.ok, true);
	const id = created.workspaceId;
	const synced = await b.wait((m) => m.type === "project_workspaces" && m.catalog.revision === 1);
	assert.equal(synced.catalog.workspaces[0].id, id);
	b.send({ type: "project_workspace_action", requestId: "stale", revision: 0, action: { kind: "delete", id } });
	assert.equal((await b.wait((m) => m.requestId === "stale")).ok, false);
	a.send({ type: "project_workspace_action", requestId: "add", revision: 1, action: { kind: "add", id, path: projects[1] } });
	assert.equal((await a.wait((m) => m.requestId === "add")).ok, true);
	await b.wait((m) => m.type === "project_workspaces" && m.catalog.revision === 2);
	a.send({ type: "get_state" });
	assert(a.messages.filter((m) => m.type === "snapshot").every((m) => m.state.cwd === projects[0]));
	const disk = JSON.parse(readFileSync(join(base, "data", "project-workspaces.json"), "utf8"));
	assert.deepEqual(disk.workspaces[0].paths, [projects[1]]);
	console.log("PASS workspace protocol: shared catalog, conflict recovery, persisted membership, unchanged cwd");
	if (process.argv.includes("--browser")) {
		// Exercise the full-width 232px navigation before the compact/mobile cases below.
		const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
		page.setDefaultTimeout(10000);
		const outgoing = [];
		page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => outgoing.push(JSON.parse(String(payload)))));
		await page.goto(`http://127.0.0.1:${port}`);
		await page.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
		const current = () => page.evaluate(() => document.querySelector(".compact-workspace-trigger > span")?.textContent ?? "");
		const currentIs = (name) => page.waitForFunction((name) => document.querySelector(".compact-workspace-trigger > span")?.textContent === name, name);
		await currentIs("Work");
		const switches = () => outgoing.filter((m) => m.type === "set_cwd").length;
		// Terminal tooltips display the absolute cwd on the first line, followed by the rename hint.
		const terminalSelector = cwd => `.term-tab-main[title^=${JSON.stringify(realpathSync(cwd))}]`;
		const tabsFor = cwd => page.locator(terminalSelector(cwd));
		const before = switches();
		await page.locator(".compact-workspace-trigger").click();
		assert.equal(await page.locator(".workspace-list-row").count(), 1);
		assert.equal(await page.locator(".workspace-list-row > button.active").count(), 1);
		await page.locator(".workspace-picker > input").fill("not-a-workspace");
		assert.equal(await page.locator(".workspace-list-row").count(), 0);
		await page.locator(".workspace-picker > input").fill("work");
		assert.equal(await page.locator(".workspace-list-row").count(), 1);
		await page.keyboard.press("Escape");
		assert.equal(await page.locator(".workspace-picker").count(), 0);
		assert.equal(await page.locator(".panel-section-title, .lp-add-project").count(), 0);
		const switcher = page.locator(".compact-workspace-trigger");
		await switcher.press("Enter");
		const addFolder = page.locator(".workspace-picker").getByRole("button", { name: "添加项目文件夹", exact: true });
		await addFolder.press("Enter");
		await page.locator(".fpk-modal").waitFor();
		assert.equal(await page.locator(".workspace-picker").count(), 0);
		await page.keyboard.press("Escape");
		await page.locator(".fpk-modal").waitFor({ state: "detached" });
		assert(await switcher.evaluate(el => el === document.activeElement), "cancel returns to the workspace switcher");
		assert.equal(switches(), before);
		assert.equal(await page.locator(".drawer-left").evaluate(el => el.getBoundingClientRect().width), 232);
		await page.locator(".project-panel-toggle").click();
		await page.evaluate(() => document.activeElement?.blur());
		await page.mouse.move(800, 400);
		assert.equal(await page.locator(".drawer-left").evaluate(el => el.getBoundingClientRect().width), 56);
		await page.mouse.move(24, 100);
		assert.equal(await page.locator(".global-navigation").evaluate(el => el.getBoundingClientRect().width), 232);
		assert.equal(await page.locator(".drawer-left").evaluate(el => el.getBoundingClientRect().width), 56);
		await page.mouse.move(800, 400);
		await page.locator(".project-panel-toggle").click();

		await page.locator(`.project-item[title="${projects[1]}"]`).waitFor();
		assert.equal(await page.locator(`.project-item[title="${projects[0]}"]`).count(), 0);
		assert.equal(switches(), before);
		const chatDirectory = page.locator(".workspace-chat-directory");
		assert.equal(await chatDirectory.getAttribute("title"), projects[0], "the new chat directory is visible when outside the workspace");
		assert(await chatDirectory.isVisible());
		assert.equal(await page.locator(".workspace-actions button").count(), 1, "only the workspace switcher is actionable above the list");
		assert.equal(await page.locator(".compact-navigation .workspace-new-chat").count(), 1, "only the listed project offers a new chat");
		assert((await page.locator(".project-row .workspace-new-chat").getAttribute("title")).includes(projects[1]));
		const newChatCount = outgoing.filter((m) => m.type === "new_chat").length;
		await page.keyboard.press("Control+n");
		await page.locator(".inputbox textarea").waitFor();
		assert.equal(outgoing.filter((m) => m.type === "new_chat").length, newChatCount + 1);
		assert.equal(switches(), before, "new chat does not switch cwd when the current project is outside the selected Workspace");
		assert.equal(await current(), "Work");
		const taskPanel = page.locator(".workspace-tasks");
		await openPanelShortcut(page, "tasks");
		await taskPanel.waitFor();
		const projectRow = await page.locator(".project-item").last().boundingBox();
		const tasks = await taskPanel.boundingBox();
		const actions = await page.locator(".workspace-actions").boundingBox();
		assert(tasks.x >= projectRow.x + projectRow.width, "tasks do not cover projects");
		assert(actions.y + actions.height <= projectRow.y, "workspace actions stay above the project list");
		await openPanelShortcut(page, "files");
		assert(await taskPanel.isHidden());
		// A stored value from the removed vertical splitter has no effect.
		await page.evaluate(() => localStorage.setItem("pi-harness:files-share", "25"));
		const fileHeight = () => page.locator(".drawer-right .right-files-pane").evaluate(el => el.clientHeight);
		const fullHeight = await fileHeight();
		assert(fullHeight >= (await page.locator(".drawer-right").boundingBox()).height - 30);
		await page.reload();
		await page.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
		assert(await taskPanel.isHidden());
		await openPanelShortcut(page, "files");
		assert.equal(await fileHeight(), fullHeight, "file tree fills the column after a reload");
		await page.locator(`.project-item[title="${projects[1]}"]`).waitFor();
		assert.equal(await current(), "Work");

		await page.locator(".compact-workspace-trigger").click();
		await page.locator(".workspace-list-row").hover();
		await page.locator(".workspace-list-row .lp-menu-trigger").click();
		await page.getByRole("menuitem", { name: "重命名", exact: true }).click();

		await page.locator(".workspace-name-dialog").waitFor();
		await page.getByRole("dialog").getByRole("textbox").fill("Engineering");
		a.send({ type: "project_workspace_action", requestId: "remote-rename", revision: 2, action: { kind: "rename", id, name: "Remote name" } });
		await currentIs("Remote name");
		assert.equal(await page.getByRole("dialog").getByRole("textbox").inputValue(), "Engineering");
		await page.getByRole("dialog").getByRole("button", { name: "重命名", exact: true }).click();
		await currentIs("Engineering");
		await page.locator(".workspace-name-dialog").waitFor({state:"detached"});
		await openPanelShortcut(page, "tasks");
		await page.locator(".activity-new-task").click();
		const taskDraft = page.locator('.activity-panel input[maxlength="2000"]');
		await taskDraft.fill("Only for the original project");
		await page.locator(`.project-item[title="${projects[1]}"]`).click();
		await page.locator(`.project-item.active[title="${projects[1]}"]`).waitFor();
		assert.equal(await chatDirectory.count(), 0, "an active project already identifies the destination");
		await openPanelShortcut(page, "files");
		await page.locator(`.workspace-file-panel .tree-root[title="${projects[1]}"]`).waitFor();
		assert.equal(await fileHeight(), fullHeight);
		await openPanelShortcut(page, "tasks");
		await page.locator(".activity-panel [data-section=todos]").waitFor();
		assert(await taskPanel.isVisible());
		assert.equal(await taskDraft.inputValue(), "", "the new project must not inherit a task draft");
		assert.equal(switches(), before + 1);
		await page.locator(`.project-item.active[title="${projects[1]}"]`).click({ button: "right" });
		assert.equal(await page.getByRole("menuitem", {name:"新对话", exact:true}).count(), 1);
		await page.keyboard.press("Escape");
		await page.screenshot({ path: join(tmpdir(), "pi-workspace-library.png") });
		await page.locator(".compact-workspace-trigger").click();
		await page.locator(".workspace-list-row").hover();
		await page.locator(".workspace-list-row .lp-menu-trigger").click();
		page.once("dialog", dialog => dialog.accept());
		await page.getByRole("menuitem", { name: "删除分组", exact: true }).click();
		await page.locator(".workspace-list-row").waitFor({ state: "detached" });

		assert(existsSync(projects[1]));
		assert.equal(await page.locator(".project-item, .session-item, .panel-projects").count(), 0, "deleting the last workspace does not expose recent projects");
		// Manage a group on a narrow viewport without closing the drawer.
		await page.setViewportSize({ width: 390, height: 844 });
		await page.keyboard.press("Escape");
		await page.locator(".topbar .brand .panel-toggle").click();
		await page.getByRole("button", { name: "新建 Workspace", exact: true }).first().click();
		await page.getByRole("dialog", { name: "新建 Workspace" }).getByRole("textbox").fill("Mobile");
		await page.getByRole("dialog", { name: "新建 Workspace" }).getByRole("button", { name: "创建 Workspace", exact: true }).click();
		await currentIs("Mobile");
		await switcher.click();
		await addFolder.click();
		await page.locator(".fpk-modal").waitFor();
		await page.keyboard.press("Escape");
		await page.locator(".fpk-modal").waitFor({ state: "detached" });
		assert(await switcher.evaluate(el => el === document.activeElement), "closing a folder picker keeps the drawer open and restores focus");
		await switcher.press("Enter");
		await page.locator(".workspace-picker > input").press("Escape");
		await page.locator(".workspace-picker").waitFor({ state: "detached" });
		assert.equal(await page.locator(".drawer-left.open").count(), 1);
		assert.equal(await page.locator(".project-item").count(), 0, "new workspaces start empty");
		assert.equal(await chatDirectory.getAttribute("title"), projects[1], "an empty workspace still uses the current directory");
		await checkEmptySidebar(page, "添加项目文件夹");
		await page.locator(".project-welcome .workspace-start-create").click();
		await page.waitForFunction(path => document.querySelector(".fpk-path")?.title === path, projects[1]);
		assert.equal(outgoing.filter(m => m.type === "browse_dirs").at(-1).path, projects[1], "add project starts in the current project, not the system drive");
		await page.locator(".fpk-modal-foot input").fill(join(base, "missing"));
		await page.locator(".fpk-open-btn").click();
		await page.locator(".fpk-modal [role=alert]").waitFor();
		await page.locator(".fpk-modal-foot input").fill(projects[0]);
		await page.locator(".fpk-open-btn").click();
		await page.locator(".fpk-modal").waitFor({ state: "detached" });
		assert.equal(await page.locator(".drawer-left.open").count(), 1);
		assert.equal(switches(), before + 1);
		const mobileNewChatCount = outgoing.filter((m) => m.type === "new_chat").length;
		await page.keyboard.press("Control+n");
		await page.waitForFunction(() => document.querySelector(".drawer-left")?.inert);
		assert.equal(outgoing.filter((m) => m.type === "new_chat").length, mobileNewChatCount + 1);
		assert.equal(switches(), before + 1);
		assert.equal(outgoing.filter((m) => m.type === "prompt").length, 0);
		await page.screenshot({ path: join(tmpdir(), "pi-53-workspaces-mobile.png") });
		await page.setViewportSize({ width: 1400, height: 900 });
		assert.equal(await page.locator(".design-workspace.left-collapsed").count(), 0, "chat starts with the global navigation expanded");
		await openWorkbenchView(page, "terminal");
		const terminal = page.locator(".workspace-tools.open .terminal-view");
		await terminal.waitFor();
		assert.equal(await page.locator(".design-workspace.left-collapsed").count(), 0, "the main project picker stays visible");
		assert.equal(await page.locator(".compact-workspace-trigger").count(), 1);
		assert.equal(await terminal.locator(".term-workspace-section, .term-project-section, .project-item, .panel-header").count(), 0);
		assert.equal(await current(), "Mobile");
		assert(await page.locator(".inputbox textarea").isVisible(), "terminal is beside the chat");
		const selectProject = async path => {
			const row = page.locator(`.project-item[title="${path}"]`);
			if (!(await row.evaluate(el => el.classList.contains("active")))) await row.click();
			await page.locator(`.project-item.active[title="${path}"]`).waitFor();
			await terminal.locator(`.term-new-row:enabled[title$="${path}"]`).waitFor();
		};
		// The left sidebar controls both panes. No shell is launched in a
		// newly selected project until the user explicitly opens it.
		await selectProject(projects[0]);
		if (await terminal.locator(".term-empty").isVisible()) await terminal.locator(".term-new-row").click();
		await tabsFor(projects[0]).waitFor();
		await page.locator(".term-xterm:not(.hidden) .xterm-helper-textarea").waitFor({ state: "attached" });
		await switcher.click();
		await addFolder.click();
		await page.locator(".fpk-modal-foot input").fill(projects[1]);
		await page.locator(".fpk-open-btn").click();
		await page.locator(".fpk-modal").waitFor({ state: "detached" });
		const firstTerminalId = outgoing.find(m => m.type === "terminal_create" && m.cwd === projects[0])?.terminalId;
		assert(firstTerminalId);
		await selectProject(projects[1]);
		await tabsFor(projects[0]).waitFor({ state: "detached" });
		const newTab = terminal.locator(".term-new-row");
		if (await terminal.locator(".term-empty").isVisible()) await newTab.click();
		await tabsFor(projects[1]).first().waitFor();
		assert.equal(await page.locator(".term-tab").count(), 1, "only this project's terminal is shown");
		await newTab.click();
		await page.waitForFunction(selector => document.querySelectorAll(selector).length === 2, terminalSelector(projects[1]));
		for (let i = 0; i < 50 && outgoing.filter(m => m.type === "terminal_create").at(-1)?.cwd !== projects[1]; i++) await sleep(100);
		assert.equal(outgoing.filter(m => m.type === "terminal_create").at(-1)?.cwd, projects[1]);
		await selectProject(projects[0]);
		await tabsFor(projects[0]).waitFor();
		assert.deepEqual([...new Set(outgoing.filter(m => m.type === "terminal_create" && m.cwd === projects[0]).map(m => m.terminalId))], [firstTerminalId], "restores the original project tab");
		assert.equal(await tabsFor(projects[1]).count(), 0);
		await page.locator('.term-xterm:not(.hidden) .xterm-helper-textarea').pressSequentially("pwd");
		await page.keyboard.press("Enter");
		await page.waitForFunction(path => document.querySelector('.term-xterm:not(.hidden)')?.textContent.includes(path), realpathSync(projects[0]));
		await selectProject(projects[1]);
		await tabsFor(projects[1]).first().waitFor();
		assert.equal(await tabsFor(projects[0]).count(), 0);
		await page.locator('.term-xterm:not(.hidden) .xterm-helper-textarea').pressSequentially("pwd");
		await page.keyboard.press("Enter");
		await page.waitForFunction(path => document.querySelector('.term-xterm:not(.hidden)')?.textContent.includes(path), realpathSync(projects[1]));
		await page.screenshot({ path: join(tmpdir(), "pi-terminal-workspace.png") });
		await terminal.locator(".tool-panel-hide").click();
		assert(await terminal.isHidden());
		await openWorkbenchView(page, "terminal");
		await terminal.waitFor();
		assert.equal(await tabsFor(projects[1]).count(), 2, "hiding the panel keeps both tabs");
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator(".workspace-tools.open .fluid-drawer-close").waitFor();
		await page.waitForFunction(() => {
			const screen = document.querySelector(".term-xterm:not(.hidden) .xterm-screen");
			return screen?.clientWidth > 0 && screen.clientWidth <= screen.closest(".term-main").clientWidth;
		});
		assert(await terminal.evaluate(element => element.scrollWidth <= element.clientWidth), "the mobile terminal has no horizontal overflow");
		assert(!outgoing.some(m => m.type === "terminal_kill"), "changing projects or panel size never kills a PTY");
		await page.screenshot({ path: join(tmpdir(), "pi-terminal-workspace-mobile.png") });
		console.log("PASS workspace browser: filtering, reload preference, search, rename, explicit project switch, non-destructive deletion");
	}
} finally {
	await browser?.close();
	for (const socket of sockets) socket.close();
	server.kill("SIGTERM");
	await Promise.race([new Promise((r) => server.once("exit", r)), sleep(5000)]);
	if (server.exitCode === null) { server.kill("SIGKILL"); await new Promise((r) => server.once("exit", r)); }
	rmSync(base, { recursive: true, force: true, maxRetries: 8 });
}
