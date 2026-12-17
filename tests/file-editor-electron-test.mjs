// Real Electron shell with a temporary Git workspace and a local-only OMP profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { testEnv } from "./lib/test-env.mjs";
import { openWorkbenchView, workspaceFixture } from "./lib/workbench-navigation.mjs";
import { electronWindow } from "./lib/electron-window.mjs";

const base = mkdtempSync(join(tmpdir(), "pi-file-electron-"));
const workspace = join(base, "workspace");
const file = join(workspace, "note.txt");
let app;
try {
	mkdirSync(workspace);
	execFileSync("git", ["init", "-q"], { cwd: workspace });
	writeFileSync(join(workspace, "note.md"), "# Electron\n\nOpen a document.");
	writeFileSync(file, "Original");
	app = await electron.launch({
		args: [".", `--user-data-dir=${join(base, "profile")}`],
		env: testEnv(workspaceFixture(join(base, "data"), [workspace])),
	});
	const page = await electronWindow(app);
	// Electron handles beforeunload via will-prevent-unload. Playwright's
	// default automatic dismissal races that native handler.
	page.on("dialog", () => {});
	const resize = async (width, height) => {
		await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
		await page.waitForFunction(width => innerWidth === width, width);
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	};
	await page.locator(".project-item.active").waitFor();
	await resize(1600, 970);
	assert.equal(Math.round((await page.locator(".drawer-left").boundingBox()).width), 232);
	await page.locator(".workspace-files-toggle").click();
	assert.equal(Math.round((await page.locator(".drawer-right").boundingBox()).width), 340);
	assert.equal(Math.round((await page.locator(".topbar").boundingBox()).height), 48);
	await page.locator(".input-tools .chip-model").waitFor();
	assert((await page.locator("body").evaluate(node => getComputedStyle(node).fontFamily)).includes("Inter"));
	await page.locator('[data-tree-node="note.md"]').click();
	const dialog = page.locator(".wiki-document-dialog[open]");
	await dialog.locator(".wiki-prose .fp-rich-document").waitFor();
	assert.equal(await dialog.locator(".fp-format-bar .wiki-unified-toolbar").count(), 1);
	await dialog.locator(".wiki-modal-header > button").last().click();
	await dialog.waitFor({ state: "detached" });
	await page.locator('[data-tree-node="note.txt"]').click();
	const editor = page.locator(".fp-editor");
	await editor.waitFor();
	await resize(1000, 760);
	assert(await page.locator('.unified-nav [data-nav-id=chat] > svg').first().isVisible());
	const chatWidth = (await page.locator(".layout > .view-pane.preview-open:not(.hidden) .main.chat-home").boundingBox()).width;
	const documentWidth = (await page.locator(".drawer-right").boundingBox()).width;
	assert(Math.abs(documentWidth / (chatWidth + documentWidth) - .45) < .002);
	await resize(1200, 800);
	await editor.fill("Native draft");
	await openWorkbenchView(page, "review");
	await page.locator(".changes-panel").waitFor();
	await openWorkbenchView(page, "chat");
	assert.equal(await editor.inputValue(), "Native draft");
	await editor.focus();
	await page.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
	await page.locator(".fp-header-status", { hasText: "已保存" }).waitFor();
	assert.equal(readFileSync(file, "utf8"), "Native draft");
	await editor.fill("unsaved");
	// Observe the actual native confirmation and select Cancel without user input.
	await app.evaluate(({ BrowserWindow, dialog }) => new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(Error("No native unload confirmation")), 5000);
		dialog.showMessageBoxSync = () => { clearTimeout(timer); resolve(); return 0; };
		BrowserWindow.getAllWindows()[0].reload();
	}));
	assert.equal(await editor.inputValue(), "unsaved");
	await page.locator(".fp-back").click();
	await page.getByRole("button", { name: "放弃修改", exact: true }).click();
	await editor.waitFor({ state: "detached" });
	assert.equal(readFileSync(file, "utf8"), "Native draft");
	console.log("PASS Electron: document toolbar, retained draft, native save, cancelled unload and discard");
} finally {
	if (app) {
		await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
		await app.close();
	}
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
