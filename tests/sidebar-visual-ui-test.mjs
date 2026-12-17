import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { contrastRatios } from "./lib/contrast.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-sidebar-visual-"));
const cwd = join(root, "projects", "pi-harness");
const other = join(root, "projects", "design-system");
const data = join(root, "data");
mkdirSync(cwd, { recursive: true });
mkdirSync(other, { recursive: true });
mkdirSync(data, { recursive: true });
mkdirSync("tests/scratch", { recursive: true });
writeFileSync(join(data, "project-workspaces.json"), JSON.stringify({
	revision: 1,
	workspaces: [
		{ id: "workspace", name: "pi-harness", paths: [cwd, other] },
		...Array.from({ length: 14 }, (_, i) => ({ id: `extra-${i}`, name: `Workspace ${i}`, paths: [] })),
	],
}));
const now = Date.now();
const yesterday = new Date(now);
yesterday.setDate(yesterday.getDate() - 1);
const activePath = join(root, "active.jsonl");
const harness = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(data) } });
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.routeWebSocket("**/ws", route => {
		const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		upstream.onMessage(wire => {
			const message = JSON.parse(String(wire));
			if (message.type === "projects") message.projects = [
				{ path: cwd, lastUsed: now, lastConversationAt: now, conversationCount: 2 },
				{ path: other, lastUsed: now - 3600000, conversationCount: 4 },
			];
			if (message.type === "sessions") message.sessions = [
				{ path: activePath, firstMessage: "可以帮我读一下浏览器里的内容", messageCount: 6, modified: now },
				{ path: join(root, "hello.jsonl"), firstMessage: "打招呼", messageCount: 2, modified: yesterday.getTime() },
			];
			if (message.type === "conversations") message.conversations = [{ id: message.activeId, title: "可以帮我读一下浏览器里的内容", cwd, messageCount: 6, isStreaming: false, sessionFile: activePath, createdAt: now }];
			route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	const active = page.locator(".session-item.active", { hasText: "可以帮我读一下浏览器里的内容" });
	await active.waitFor();
	await page.evaluate(() => document.documentElement.classList.add("pi-desktop", "pi-desktop-darwin"));
	await page.evaluate(() => document.fonts.ready);
	const geometry = await page.evaluate(() => ({
		brand: document.querySelector(".compact-brand .brand-wordmark").getBoundingClientRect().toJSON(),
		brandViewBox: document.querySelector(".compact-brand .brand-wordmark").getAttribute("viewBox"),
		projectRow: document.querySelector(".project-item.active").getBoundingClientRect().left,
		sessionRow: document.querySelector(".session-item.active").getBoundingClientRect().left,
		directoryBorder: getComputedStyle(document.querySelector(".compact-navigation .workspace-directory")).borderTopWidth,
		selectedShadow: getComputedStyle(document.querySelector(".session-item.active")).boxShadow,
		footerPresent: !!document.querySelector(".compact-navigation .sidebar-footer"),
	}));
	assert.equal(geometry.brand.height, 22, "compact sidebar wordmark");
	assert(Math.abs(geometry.brand.width / geometry.brand.height - 1404 / 230) < 0.01, "the wordmark keeps its aspect ratio");
	assert.equal(geometry.brandViewBox, "384 254 1404 230", "shared BrandWordmark crop");
	assert.equal(geometry.sessionRow - geometry.projectRow, 8, JSON.stringify(geometry));
	assert.equal(geometry.directoryBorder, "0px");
	assert.equal(geometry.selectedShadow, "none");
	assert.equal(await active.getAttribute("aria-current"), "true");
	assert.match(await active.getAttribute("title"), /可以帮我读一下浏览器里的内容/, "hover exposes the truncated title");
	const title = active.locator(".session-title");
	assert(await title.evaluate(node => node.clientWidth >= 125 && node.scrollWidth > node.clientWidth));
	assert.equal(geometry.footerPresent, false);
	const actions = page.getByRole("group", { name: "快捷操作", exact: true });
	const header = actions.locator(".workspace-projects-bar");
	const switcher = actions.locator(".compact-workspace-trigger");
	assert.equal(await switcher.locator("small").innerText(), "Workspace");
	assert.equal(await switcher.locator("span").innerText(), "pi-harness");
	assert(await switcher.locator(".workspace-book").isVisible());
	assert.equal(await header.locator("button, svg").count(), 0, "Projects is a plain label");
	assert.equal(await actions.locator("button").count(), 1, "the workspace switcher is the only button above the project list");
	assert.equal(await page.locator(".compact-navigation .workspace-actions h2, .unified-nav .nav-divider").count(), 0);
	assert.equal(await actions.locator(".workspace-new-chat").count(), 0, "no duplicate action above the workspace card");
	const newChat = page.getByRole("button", { name: "在「pi-harness」中新建对话", exact: true });
	const otherNewChat = page.getByRole("button", { name: "在「design-system」中新建对话", exact: true });
	assert(await newChat.locator("svg").isVisible() && await otherNewChat.locator("svg").isVisible());
	assert.match(await newChat.getAttribute("aria-keyshortcuts"), /^(Meta|Control)\+N$/);
	assert.equal(await otherNewChat.getAttribute("aria-keyshortcuts"), null);
	assert.equal(await actions.locator(".workspace-chat-directory").count(), 0);
	assert.equal(await actions.locator(".workspace-projects-label").innerText(), "Projects");
	const actionStyle = button => button.evaluate(el => {
		const control = getComputedStyle(el);
		const icon = getComputedStyle(el.querySelector("svg"));
		return {
			size: [control.width, control.height], radius: control.borderRadius,
			background: control.backgroundColor, shadow: control.boxShadow,
			icon: [icon.width, icon.height, icon.color, icon.strokeWidth],
		};
	});
	const composeStyle = await actionStyle(newChat);
	assert.deepEqual(await actionStyle(otherNewChat), composeStyle, "all project rows use the same compose button");
	assert.deepEqual(composeStyle.size, ["28px", "28px"]);
	assert.equal(composeStyle.background, "rgba(0, 0, 0, 0)");
	assert.equal(composeStyle.shadow, "none");
	const project = page.locator(".project-item.active");
	const otherCount = page.locator(".project-item:not(.active) .project-count");
	assert(await project.locator(".project-book").isVisible());
	assert.equal(await project.locator(".project-path").innerText(), "projects/pi-harness");
	assert.equal(await project.getAttribute("title"), cwd);
	assert.equal(await project.locator(".project-count").innerText(), "2");
	assert.equal(await otherCount.innerText(), "4");
	assert.equal(await otherCount.getAttribute("aria-label"), "4 个对话");
	await page.locator(".workspace-tasks-toggle").click();
	const layout = await page.evaluate(() => {
		const box = selector => document.querySelector(selector).getBoundingClientRect();
		return {
			switcher: box(".compact-workspace-trigger").toJSON(),
			caption: box(".compact-workspace-trigger small").toJSON(),
			name: box(".compact-workspace-trigger > span").toJSON(),
			header: box(".workspace-projects-bar").toJSON(),
			projectName: box(".project-item.active .project-name").toJSON(),
			path: box(".project-item.active .project-path").toJSON(),
			count: box(".project-item.active .project-count").toJSON(),
			actions: box(".workspace-actions").toJSON(),
			newChat: box(".project-item.active + .lp-menu-zone .workspace-new-chat").toJSON(),
			firstProject: box(".project-item.active").top,
			projectBottom: box(".project-item.active").bottom,
			projects: box(".project-item:not(.active)").right,
			taskLeft: box('[data-pane="tasks"]').left,
			edges: ['[data-pane="tasks"]', ".inputbox"].map(selector => box(selector).bottom),
		};
	});
	assert(layout.switcher.top === layout.actions.top && layout.switcher.bottom < layout.header.top, JSON.stringify(layout));
	assert(layout.caption.bottom <= layout.name.top && layout.caption.left === layout.name.left, "Workspace and its name stack in the card");
	assert(layout.switcher.width === layout.actions.width && layout.switcher.height >= 56);
	assert(layout.header.bottom <= layout.firstProject, "the header stays above the first project");
	assert(layout.projectName.bottom <= layout.path.top && layout.projectName.left === layout.path.left, "the path is below the project name");
	assert(layout.projectName.right < layout.count.left && layout.count.bottom <= layout.path.top, "the count sits beside the project name");
	assert(layout.path.right < layout.newChat.left && layout.count.right < layout.newChat.left, "the action leaves the path and count unobscured");
	assert.equal(layout.header.right - layout.newChat.right, 6, "compose stays inset from the right edge");
	assert.equal(layout.newChat.top + layout.newChat.bottom, layout.firstProject + layout.projectBottom, "compose is vertically centered in the project row");
	assert(await project.locator(".project-path").evaluate(el => el.scrollWidth <= el.clientWidth), "the default width fits the reference path");
	assert(layout.actions.bottom <= layout.firstProject, "quick actions stay above the project list");
	assert(layout.projects < layout.taskLeft, JSON.stringify(layout));
	const tasks = page.locator('.workspace-tasks [data-pane="tasks"]');
	async function checkTaskPosition(expectedTop) {
		const card = await tasks.boundingBox();
		const top = (await actions.boundingBox()).y;
		const body = await page.locator(".layout").boundingBox();
		assert(Math.abs(card.y + card.height + 16 - body.y - body.height) <= 1, "the task card stays at the bottom");
		if (expectedTop !== undefined) assert.equal(top, expectedTop, "quick actions stay in place");
		return top;
	}
	const actionsTop = await checkTaskPosition();
	assert(Math.max(...layout.edges) - Math.min(...layout.edges) <= 2, "tasks and composer share a baseline");
	await project.hover();
	await project.locator(".project-disclosure").waitFor();
	await project.click();
	assert.equal(await project.getAttribute("aria-expanded"), "false");
	assert.equal(await project.locator(".project-count").innerText(), "2", "the count survives collapse");
	assert(await newChat.isVisible(), "compose stays available when the project is collapsed");
	assert.equal(await project.locator(".project-path").innerText(), "projects/pi-harness");
	assert(!await active.isVisible());
	await checkTaskPosition(actionsTop);
	await project.click();
	await active.waitFor();
	const extraSections = ["agents", "jobs"].map(section => tasks.locator(`[data-section="${section}"] h3 button`));
	for (const button of extraSections) {
		assert.equal(await button.getAttribute("aria-expanded"), "true");
		await button.click();
	}
	await checkTaskPosition(actionsTop);
	const taskTitle = tasks.getByRole("heading", { level: 2, name: "任务", exact: true });
	assert.equal(await taskTitle.locator("button, svg, [aria-expanded]").count(), 0, "the task title is static");
	await taskTitle.click();
	assert.equal(await tasks.getAttribute("data-view"), "detail");
	await checkTaskPosition(actionsTop);
	for (const button of extraSections) await button.click();
	await tasks.locator('[data-section="todos"]').getByText("暂无任务", { exact: true }).waitFor();
	assert.equal(await tasks.locator(".activity-new-task").count(), 1, "a manually opened task panel allows the first task");
	const noteOffsets = await tasks.locator(".activity-body > .omp-note").evaluateAll(notes =>
		notes.map(note => note.getBoundingClientRect().left + parseFloat(getComputedStyle(note).paddingLeft)));
	assert.equal(noteOffsets.length, 3);
	assert.equal(new Set(noteOffsets).size, 1, "all empty messages align");
	await checkTaskPosition(actionsTop);
	async function checkAddFolder() {
		await switcher.press("Enter");
		const addFolder = actions.getByRole("button", { name: "添加项目文件夹", exact: true });
		assert(await addFolder.locator("svg").isVisible());
		await addFolder.press("Enter");
		const dialog = page.locator(".fpk-modal");
		await dialog.waitFor();
		assert(await dialog.evaluate(el => el.contains(document.activeElement)));
		assert(await dialog.evaluate(el => Math.abs(el.getBoundingClientRect().left + el.getBoundingClientRect().right - innerWidth) <= 2),
			"the picker is centered on the viewport even inside the mobile drawer");
		await page.keyboard.press("Escape");
		await dialog.waitFor({ state: "detached" });
		assert(await switcher.evaluate(el => el === document.activeElement), "Escape returns to the workspace switcher");
	}
	await checkAddFolder();
	await active.hover();
	await active.click({ button: "right" });
	const menu = page.locator(".session-action-menu");
	await menu.waitFor();
	await page.keyboard.press("Escape");
	await menu.waitFor({ state: "detached" });
	await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
	await page.mouse.move(0, 0);
	await page.locator(".compact-navigation .global-navigation").screenshot({ path: "tests/scratch/sidebar-visual-light.png" });
	for (const theme of ["warm", "mist", "sage", "oat", "graphite"]) {
		await page.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
			document.documentElement.dataset.appearance = theme === "graphite" ? "dark" : "light";
		}, theme);
		for (const result of await contrastRatios(page, ".session-title, .session-time, .tree-search, .compact-workspace-trigger > span, .compact-workspace-trigger small, .workspace-projects-label, .project-count, .project-path, .project-name, .workspace-tasks .activity-body > .omp-note, .workspace-tasks header [role=status]")) {
			assert(result.ratio >= 4.5, theme + " " + JSON.stringify(result));
		}
	}
	await page.locator(".compact-navigation .global-navigation").screenshot({ path: "tests/scratch/sidebar-visual-dark.png" });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await page.emulateMedia({ reducedMotion: "reduce" });
	assert.equal(await page.locator(".compact-workspace-trigger").evaluate(element => getComputedStyle(element).transitionDuration), "0s");
	await page.setViewportSize({ width: 1100, height: 670 });
	await switcher.click();
	const picker = actions.locator(".workspace-picker");
	await picker.waitFor();
	assert(await picker.evaluate(el => {
		const card = el.parentElement.querySelector(".compact-workspace-trigger").getBoundingClientRect();
		const menu = el.getBoundingClientRect();
		const rail = el.closest(".global-navigation").getBoundingClientRect();
		return card.left === menu.left && card.right === menu.right && menu.bottom <= rail.bottom;
	}), "the workspace menu aligns with the card and fits below the macOS title bar");
	assert(await picker.locator(".workspace-list").evaluate(el => el.scrollHeight > el.clientHeight));
	assert(await picker.evaluate(el => el.scrollHeight <= el.clientHeight), "only the list scrolls, leaving both actions visible");
	await page.keyboard.press("Escape");
	assert(await switcher.evaluate(el => el === document.activeElement));
	await page.setViewportSize({ width: 1100, height: 340 });
	assert((await header.boundingBox()).y < (await newChat.boundingBox()).y, "short windows keep compose with its project");
	const switcherCenters = await page.locator(".compact-workspace-trigger > :visible").evaluateAll(items =>
		items.map(el => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2));
	assert(Math.max(...switcherCenters) - Math.min(...switcherCenters) < 1, "the compact workspace name and icons stay centered");
	const compactTop = await checkTaskPosition();
	assert(await page.locator(".projects-scroll").evaluate(el => el.scrollHeight > el.clientHeight), "history can scroll in a short window");
	const pinned = await header.boundingBox();
	const rowAction = await newChat.boundingBox();
	await page.locator(".projects-scroll").evaluate(el => { el.scrollTop = el.scrollHeight; });
	assert.deepEqual(await header.boundingBox(), pinned, "the project header stays put while history scrolls");
	assert((await newChat.boundingBox()).y < rowAction.y, "compose scrolls with its project");
	await page.locator(".projects-scroll").evaluate(el => { el.scrollTop = 0; });
	await checkTaskPosition(compactTop);
	await page.evaluate(() => {
		document.documentElement.classList.remove("pi-desktop", "pi-desktop-darwin");
		document.documentElement.dataset.theme = "warm";
		document.documentElement.dataset.appearance = "light";
	});
	await page.locator(".workspace-tasks-toggle").click();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.locator(".topbar .brand .panel-toggle").click();
	await page.waitForFunction(() => !document.querySelector(".drawer-left").inert);
	await active.waitFor({ state: "visible" });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await page.locator(".drawer-left .compact-navigation .global-navigation").screenshot({ path: "tests/scratch/sidebar-visual-mobile.png" });
	await page.setViewportSize({ width: 320, height: 568 });
	assert(await newChat.isVisible() && await switcher.isVisible(), "both actions stay available on a small portrait phone");
	await checkAddFolder();
	assert(await page.locator(".drawer-left.open").isVisible());
	await page.keyboard.press("Escape");
	await page.waitForFunction(() => document.querySelector(".drawer-left").inert);
	await page.evaluate(() => localStorage.setItem("pi-harness:lang", "en"));
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.reload();
	await page.locator(".session-time", { hasText: "Yesterday" }).waitFor();
	await page.evaluate(() => document.fonts.ready);
	const english = page.getByRole("group", { name: "Quick actions" });
	assert.equal(await english.locator(".workspace-projects-label").innerText(), "Projects");
	assert(await page.getByRole("button", { name: "New chat in pi-harness", exact: true }).isVisible());
	assert.equal(await english.locator("button").count(), 1);
	await english.locator(".compact-workspace-trigger").click();
	assert(await english.getByRole("button", { name: "Add a project folder", exact: true }).isVisible());
	await page.keyboard.press("Escape");
	assert.equal(await otherCount.getAttribute("aria-label"), "4 chats");
	await page.locator(".resize-left").press("ArrowLeft");
	assert(await english.locator("button span:visible").evaluateAll(labels => labels.every(label =>
		label.offsetHeight <= parseFloat(getComputedStyle(label).lineHeight) && label.scrollWidth <= label.clientWidth + 1)),
		"the workspace name fits on one line at minimum rail width");
	assert(await page.locator(".projects-scroll").evaluate(el => el.scrollWidth <= el.clientWidth + 1),
		"project paths and badges fit without scrolling sideways");
	assert.deepEqual(errors, []);
	console.log("PASS sidebar visual hierarchy, wordmark proportions, context menu, dark theme, reduced motion and mobile drawer");
} finally {
	await browser?.close();
	await harness.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
