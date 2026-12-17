import { openPanelShortcut, openWorkbenchView } from "./lib/workbench-navigation.mjs";
/** Real browser + isolated backend, zero model tokens. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { profileEnv } from "./lib/omp-profile.mjs";
import { rmSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { setTimeout as sleep } from "node:timers/promises";

const root = mkdtempSync(join(tmpdir(), "file-editor-ui-"));
const cwd = join(root, "workspace");
mkdirSync(cwd);
execFileSync("git", ["init", "-q"], { cwd });
mkdirSync(join(cwd, "sub"));
writeFileSync(join(cwd, "sub", "note.txt"), "# Original\n");
for (let n = 0; n < 100; n++) writeFileSync(join(cwd, "sub", `z${String(n).padStart(3, "0")}.txt`), String(n));
writeFileSync(join(cwd, "code.ts"), "export const value = 42;\n");
writeFileSync(join(cwd, "large.txt"), "a".repeat(512 * 1024 + 1));
writeFileSync(join(cwd, "clip.mp4"), "");
writeFileSync(join(cwd, "binary.bin"), Buffer.from([0, 1, 2]));
writeFileSync(join(cwd, "pixel.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const otherCwd = join(root, "other");
mkdirSync(otherCwd);
writeFileSync(join(otherCwd, "note.txt"), "other workspace");
writeFileSync(join(otherCwd, "second.txt"), "second file");
let server, browser;
try {
	const env = profileEnv(join(root, "data"));
	writeFileSync(join(env.PI_WEB_DATA_DIR, "project-workspaces.json"), JSON.stringify({
		revision: 1, workspaces: [{ id: "fixture", name: "Workspace", paths: [cwd, otherCwd] }],
	}));
	server = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: cwd } });
	browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
	page.setDefaultTimeout(12000);
	const startEditing = () => page.locator(".fp-editor").waitFor();
	const errors = [];
	let socket, upstream, disconnectSave = false;
	const reads = [];
	const incoming = [];
	const outgoing = [];
	await page.routeWebSocket("**/ws", (route) => {
		socket = route;
		upstream = route.connectToServer();
		route.onMessage((wire) => {
			const msg = JSON.parse(wire.toString());
			outgoing.push(msg);
			if (disconnectSave && msg.type === "write_file") { disconnectSave = false; upstream.close(); route.close(); return; }
			upstream.send(wire);
		});
		upstream.onMessage((wire) => {
			const msg = JSON.parse(wire.toString());
			if (msg.type === "file_content") reads.push(msg);
			if (msg.type === "file_result" || msg.type === "cwd_result") incoming.push(msg);
			route.send(wire);
		});
	});
	page.on("pageerror", (error) => errors.push(error.message));
	await page.goto("http://127.0.0.1:" + server.port);
	await page.locator(".project-item.active").waitFor();
	assert.equal(await page.locator('.unified-nav [data-nav-id=chat]').getAttribute('aria-current'), 'page');
	const toggle = page.locator(".workspace-files-toggle");
	const tasks = page.locator(".workspace-tasks .activity-panel");
	assert.equal(await toggle.getAttribute("aria-expanded"), "false");
	assert(await tasks.isHidden());
	await openPanelShortcut(page, "files");
	await page.locator(".tree-root:focus").waitFor();
	assert(await tasks.isHidden(), "opening Files leaves Tasks closed");
	await page.locator(".panel-right").waitFor();
	const drawerWidth = Math.round((await page.locator(".drawer-right").boundingBox()).width);
	await page.locator(".file-dir-main", { hasText: "sub" }).click();
	await page.locator(".file-name", { hasText: "note.txt" }).click();
	await startEditing();
	const initialEditorWidth = Math.round((await page.locator(".drawer-right").boundingBox()).width);
	assert(Math.abs(initialEditorWidth / (initialEditorWidth + (await page.locator(".layout > .view-pane.preview-open:not(.hidden) .main").first().boundingBox()).width) - .45) < .002);
	for (const width of [1000, 1100, 1280, 1600]) {
		await page.setViewportSize({ width, height: 950 });
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		const chatWidth = (await page.locator(".layout > .view-pane.preview-open:not(.hidden) .main").first().boundingBox()).width;
		const documentWidth = (await page.locator(".drawer-right").boundingBox()).width;
		assert(Math.abs(documentWidth / (chatWidth + documentWidth) - .45) < .002, `45% editor at ${width}`);
	}
	await page.setViewportSize({ width: 1440, height: 950 });
	const resize = await page.locator(".resize-right").boundingBox();
	await page.mouse.move(resize.x + resize.width / 2, resize.y + 100);
	await page.mouse.down();
	await page.mouse.move(resize.x - 37, resize.y + 100);
	await page.mouse.up();
	const editWidth = Math.round((await page.locator(".drawer-right").boundingBox()).width);
	assert(editWidth > initialEditorWidth);
	const ratio = editWidth / ((await page.locator(".layout > .view-pane.preview-open:not(.hidden) .main").first().boundingBox()).width + editWidth);
	await page.setViewportSize({ width: 1000, height: 950 });
	const resizedEditor = (await page.locator(".drawer-right").boundingBox()).width;
	const resizedChat = (await page.locator(".layout > .view-pane.preview-open:not(.hidden) .main").first().boundingBox()).width;
	assert(Math.abs(resizedEditor / (resizedEditor + resizedChat) - ratio) < 0.002);
	await page.setViewportSize({ width: 1440, height: 950 });
	const editor = page.locator(".fp-editor");
	await editor.fill("# Draft preview\n");
	assert(await tasks.isHidden(), "the editor does not open Tasks");
	await openPanelShortcut(page, "tasks");
	await page.locator(".drawer-tasks.open .activity-panel [data-section=todos]:focus").waitFor();
	assert.equal(await editor.inputValue(), "# Draft preview\n", "opening tasks never leaves a dirty file");
	assert(!await page.locator(".fp-leave").isVisible(), "a task visit does not trigger the file navigation guard");
	await page.keyboard.press("Escape");
	await page.locator(".drawer-tasks").waitFor({ state: "hidden" });

	assert.equal(readFileSync(join(cwd, "sub/note.txt"), "utf8"), "# Original\n");

	await editor.focus();
	await page.keyboard.press("Control+s");
	await page.waitForFunction(() => document.querySelector(".fp-header-status")?.textContent?.includes("已保存"));
	assert.equal(readFileSync(join(cwd, "sub/note.txt"), "utf8"), "# Draft preview\n");
	console.log("✓ inline editor and confirmed save to disk");
	await editor.fill("retained draft");
	writeFileSync(join(cwd, "sub/note.txt"), "external update");
	await page.locator(".fp-header-save").click();
	await page.locator(".fp-notice", { hasText: "磁盘内容已改变" }).waitFor();
	assert.equal(await editor.inputValue(), "retained draft");
	assert.equal(readFileSync(join(cwd, "sub/note.txt"), "utf8"), "external update");
	await page.locator(".fp-back").click();
	await page.locator(".fp-leave").getByRole("button", { name: "取消", exact: true }).click();
	assert.equal(await editor.inputValue(), "retained draft");
	await page.locator(".fp-back").click();
	await page.getByRole("button", { name: "保存后继续", exact: true }).click();
	await page.locator(".fp-header-status", { hasText: "保存失败" }).waitFor();
	assert.equal(await editor.inputValue(), "retained draft");
	page.once("dialog", (dialog) => dialog.accept());
	await page.getByRole("button", { name: "覆盖磁盘文件", exact: true }).click();
	await page.waitForFunction(() => document.querySelector(".fp-header-status")?.textContent?.includes("已保存"));
	assert.equal(readFileSync(join(cwd, "sub/note.txt"), "utf8"), "retained draft");
	await page.locator(".fp-back").click();
	await openPanelShortcut(page, "files");
	await page.locator(".file-name", { hasText: "note.txt" }).waitFor();
	assert(await tasks.isHidden());
	assert.equal(await page.locator(".file-dir-main", { hasText: "sub" }).evaluate((node) => node.closest('[role="treeitem"]').getAttribute("aria-expanded")), "true");

	console.log("✓ conflict, failed save retains draft, cancel departure, explicit overwrite, directory restoration");
	assert.equal(Math.round((await page.locator(".drawer-right").boundingBox()).width), drawerWidth);
	const target = page.locator(".file-name", { hasText: "z050.txt" });
	await target.scrollIntoViewIfNeeded();
	const scroll = await page.locator(".panel-right .panel-body").evaluate((node) => node.scrollTop);
	assert(scroll > 0);
	await target.click();
	await startEditing();
	assert.equal(await editor.count(), 1);
	assert.equal(Math.round((await page.locator(".drawer-right").boundingBox()).width), editWidth);
	await page.locator(".fp-back").click();
	await target.waitFor();
	assert.equal(await page.locator(".panel-right .panel-body").evaluate((node) => node.scrollTop), scroll);
	console.log("✓ separate remembered widths and directory scroll restoration");

	await page.locator(".file-dir-main", { hasText: "sub" }).click();
	for (const name of ["large.txt", "binary.bin", "pixel.png", "clip.mp4"]) {
		await page.locator(".file-name", { hasText: name }).click();
		await page.waitForFunction(() => !document.querySelector(".fp-empty")?.textContent?.includes("加载"));
		if (name === "pixel.png" || name === "clip.mp4") await page.locator(".fp-media").waitFor();
		else await page.locator(name === "large.txt" ? ".fp-code" : ".fp-hex").waitFor();
		assert.equal(await page.locator(".fp-editor").count(), 0);
		await page.locator(".fp-back").click();
	}
	console.log("✓ image/video containers, binary and truncated file read-only");
	await page.locator(".file-name", { hasText: "code.ts" }).click();
	await page.locator(".fp-code-ink .hljs-keyword").first().waitFor();
	assert.equal(await page.locator(".fp-edit-number").first().textContent(), "1");
	assert.equal(await editor.count(), 1);
	await page.locator(".fp-back").click();
	await page.keyboard.press("Escape");
	await page.locator(".code-workspace").waitFor({ state: "detached" });
	// Reopen the same path with a new request id; an old response must not reset the draft.
	await openPanelShortcut(page, "files");
	await page.locator(".file-dir-main", { hasText: "sub" }).click();
	await page.locator(".file-name", { hasText: "note.txt" }).click();
	await startEditing();
	await editor.waitFor();
	await editor.fill("protected draft");
	socket.send(JSON.stringify(reads[0]));
	await sleep(150);
	assert.equal(await editor.inputValue(), "protected draft");
	const element = await editor.elementHandle();
	await editor.evaluate((node) => { node.focus(); node.setSelectionRange(3, 3); });
	// Terminal slides over the inline preview. Wait for the drawer to cover
	// the editor, which must still own its selection when the drawer closes.
	const terminalFocus = page.locator(".term-xterm:not(.hidden) .xterm-helper-textarea:focus");
	await openWorkbenchView(page, "terminal");
	await terminalFocus.waitFor({ state: "attached" });
	await page.waitForFunction(node => {
		const box = node.getBoundingClientRect();
		return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
			?.closest('.workspace-tools[data-fluid-drawer="overlay"]');
	}, element);
	await openWorkbenchView(page, "terminal");
	await page.locator(".workspace-tools").waitFor({ state: "hidden" });
	assert.equal(await editor.inputValue(), "protected draft");
	assert(await element.evaluate(node => node.isConnected && node.selectionStart === 3));
	for (const view of ["review", "nodes"]) {
		await openWorkbenchView(page, view);
		assert.equal(await editor.isVisible(), false, "draft hidden in " + view);
		await openWorkbenchView(page, "chat");
		assert.equal(await editor.inputValue(), "protected draft");
		assert(await element.evaluate(node => node.isConnected && node.selectionStart === 3));
	}
	assert.equal(await editor.inputValue(), "protected draft");
	assert.equal(await element.evaluate((node) => node === document.querySelector(".fp-editor") && node.selectionStart === 3), true);
	for (let n = 0; n < 5; n++) socket.send(JSON.stringify({ type: "notice", level: "info", text: "render-" + n }));
	await sleep(100);
	assert.equal(await element.evaluate((node) => node === document.querySelector(".fp-editor") && node.selectionStart === 3), true);
	// Hidden file tree has no polling or watcher-driven list requests.
	const before = outgoing.filter((msg) => msg.type === "list_files").length;
	await sleep(10500);
	assert.equal(outgoing.filter((msg) => msg.type === "list_files").length, before);
	// Advertise a synthetic desktop view. Cancel before any browser IPC or
	// permissions can run. Its panel occupies the same space as the editor.
	await page.evaluate(() => { window.electronAPI = { browser: {} }; });
	socket.send(JSON.stringify({ type: "notice", level: "info", text: "enable browser button" }));
	await openWorkbenchView(page, "browser");
	await page.locator(".fp-leave").getByRole("button", { name: "取消", exact: true }).click();
	assert.equal(await editor.inputValue(), "protected draft");
	assert.equal(await page.locator(".embedded-browser").count(), 0);
	await page.evaluate(() => { delete window.electronAPI; });
	// A chat shortcut cannot save the file editor.
	await page.locator(".inputbar textarea").evaluate((node) => {
		node.focus();
		node.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
	});
	assert.equal(readFileSync(join(cwd, "sub/note.txt"), "utf8"), "retained draft");
	disconnectSave = true;
	await editor.focus();
	await page.keyboard.press("Control+s");
	await page.locator(".fp-header-status", { hasText: "保存失败" }).waitFor();
	assert.equal(await editor.inputValue(), "protected draft");
	await sleep(1800);
	await page.locator(".fp-back").click();
	await page.getByRole("button", { name: "放弃修改", exact: true }).click();
	if (await toggle.getAttribute("aria-expanded") === "true") await toggle.click();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.locator('.drawer-right[data-fluid-drawer="overlay"]:not(.open)').waitFor({ state: "attached" });
	await toggle.click();
	await page.locator(".drawer-right.open").waitFor();
	const note = page.locator(".file-name", { hasText: "note.txt" });
	if (!await note.isVisible()) await page.locator(".file-dir-main", { hasText: "sub" }).click();
	await note.click();
	await startEditing();
	assert.match(await page.locator(".drawer-right").getAttribute("class"), /open/);
	await editor.fill("mobile draft");
	await page.locator(".fp-back").click();
	await page.getByRole("button", { name: "放弃修改", exact: true }).click();
	await page.locator(".file-name", { hasText: "note.txt" }).waitFor();
	await page.setViewportSize({ width: 1440, height: 950 });
	await page.locator(".drawer-right:not([data-fluid-drawer])").waitFor();
	await page.locator(".file-name", { hasText: "note.txt" }).click();
	await startEditing();
	await editor.fill("workspace draft");
	const switchProject = () => page.locator(".project-item[title=" + JSON.stringify(otherCwd) + "]").click();
	await switchProject();
	await page.locator(".fp-leave").getByRole("button", { name: "取消", exact: true }).click();
	assert.equal(await editor.inputValue(), "workspace draft");
	await switchProject();
	await page.getByRole("button", { name: "保存后继续", exact: true }).click();
	await openPanelShortcut(page, "files");
	await page.locator(".file-name", { hasText: "note.txt" }).waitFor().catch(async (error) => {
		console.error(await page.locator("body").innerText(), outgoing.slice(-10), incoming.slice(-10));
		throw error;
	});
	await page.locator(".file-name", { hasText: "note.txt" }).click();
	await startEditing();
	await page.waitForFunction(() => document.querySelector(".fp-editor")?.value === "other workspace");
	assert.equal(readFileSync(join(cwd, "sub/note.txt"), "utf8"), "workspace draft");
	socket.send(JSON.stringify({ ...reads[0], path: "note.txt" }));
	await sleep(150);
	assert.equal(await editor.inputValue(), "other workspace");
	console.log("✓ project departure save/cancel and workspace response isolation");
	await editor.press("Home");
	await editor.press("Shift+End");
	await page.locator(".fp-quote-selection").click();
	await page.locator(".attach-chip.lines").waitFor();
	await page.locator(".fp-reference").click();
	await page.locator(".attach-chip.reference").waitFor();
	await editor.fill("search departure draft");
	await openWorkbenchView(page, "terminal");
	// Once mounted, the terminal takes focus and handles Ctrl+K itself.
	// Invoke the workspace shortcut from the active toolbar button.
	await terminalFocus.waitFor({ state: "attached" });
	await page.locator('.unified-nav [data-nav-id="terminal"]').press("Control+k");
	await page.locator(".gs-input-row input").fill("second");
	await page.locator(".gs-item", { hasText: "second.txt" }).click();
	await page.getByRole("button", { name: "放弃修改", exact: true }).click();
	await page.locator(".fp-code-editor").waitFor();
	await startEditing();
	await page.waitForFunction(() => document.querySelector(".fp-editor")?.value === "second file");
	assert.equal(await page.locator(".fp-overlay").count(), 0);
	console.log("✓ line and whole-file attachments, global search with unsaved departure");

	assert.deepEqual(errors, []);
	console.log("✓ narrow drawer stays open and discard navigation");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
