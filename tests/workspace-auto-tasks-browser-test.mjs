import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";

await withSnapshotBrowser([["web", 1440, "zh"], ["darwin", 1100, "en"], ["win32", 1280, "zh"], ["web", 390, "en"]], async ({
	page, snapshot, sent, base, width,
}) => {
	const tasks = page.locator(".workspace-tasks-toggle");
	const files = page.locator(".workspace-files-toggle");
	const activity = page.locator(".activity-panel");
	const input = page.locator(".inputbar textarea");
	const todo = (text, status = "pending") => ({ text, status, phase: "Plan" });
	const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	const closed = async () => {
		await frame();
		assert(await activity.isHidden());
		assert.equal(await tasks.getAttribute("aria-expanded"), "false");
		assert.equal(await files.getAttribute("aria-expanded"), "false");
		assert(await page.locator(".layout > .resize-right").isHidden());
	};
	const dismiss = async () => {
		if (width <= 900) await page.locator(".drawer-tasks.open .fluid-drawer-close").click();
		else await tasks.click();
		await closed();
	};
	await closed();
	assert(!sent.some(msg => msg.type === "list_files"), "closed files do not query the tree");
	snapshot({}, { todos: [todo("History")] });
	await activity.getByText("History", { exact: true }).waitFor({ state: "attached" });
	await closed();
	snapshot({ isStreaming: true }, { todos: [] });
	await input.fill("Keep this prompt");
	await closed();
	const list = [todo("Inspect the interface", "in_progress"), todo("Test interactions")];
	snapshot({ isStreaming: true }, { todos: list });
	await activity.getByText(list[0].text, { exact: true }).waitFor();
	assert.equal(await tasks.getAttribute("aria-expanded"), "true");
	assert(await page.locator(".right-files-pane").isHidden());
	assert(await input.evaluate(node => node === document.activeElement), "a live plan never takes input focus");
	assert.equal(await input.inputValue(), "Keep this prompt");
	assert(!sent.some(msg => msg.type === "omp_activity"), "revealing a plan does not cause a second refresh");
	await activity.locator('[data-section=todos] h3 button').click();
	await dismiss();
	snapshot({ isStreaming: true }, { todos: [todo(list[0].text, "completed"), todo(list[1].text, "in_progress")] });
	await closed();
	snapshot({ isStreaming: true }, { todos: [...list, todo("New detail")] });
	await closed();
	snapshot({}, { todos: list.map(item => ({ ...item, status: "completed" })) });
	await closed();

	await openWorkbenchView(page, "terminal");
	const terminal = page.locator(".terminal-view .xterm-helper-textarea").first();
	await terminal.waitFor({ state: "attached" });
	await terminal.focus();
	snapshot({ isStreaming: true }, { todos: [todo("New plan in Terminal")] });
	await activity.getByText("New plan in Terminal", { exact: true }).waitFor({ state: "attached" });
	await frame();
	assert(await terminal.evaluate(node => node === document.activeElement), "terminal keeps its keyboard focus");
	assert(await page.locator(".terminal-view").isVisible() && await activity.isHidden());
	snapshot({}, { todos: [] });
	await activity.locator(".omp-todo-list").waitFor({ state: "detached" });
	await page.locator(".inputbar textarea.chat-prompt-field").focus();
	snapshot({ isStreaming: true }, { todos: [todo("New plan from chat")] });
	await activity.getByText("New plan from chat", { exact: true }).waitFor();
	assert(await page.locator(".terminal-view").isHidden());
	assert(!sent.some(msg => msg.type === "terminal_kill"));
	await dismiss();
	snapshot({ sessionId: base.sessionId + "-other", isStreaming: true }, { todos: [todo("Restored session")] });
	await closed();
	snapshot({ sessionId: base.sessionId + "-other", isStreaming: true }, { todos: [] });
	await closed();
	await files.click();
	await page.locator(".tree-root").waitFor();
	snapshot({ sessionId: base.sessionId + "-other", isStreaming: true }, { todos: [todo("Run checks")] });
	await activity.getByText("Run checks", { exact: true }).waitFor();
	assert.equal(await files.getAttribute("aria-expanded"), "false");
	assert(await page.locator(".right-files-pane").isHidden());
	await dismiss();

	// A new plan must not cover an unfinished file creation form.
	const session = { sessionId: base.sessionId + "-other" };
	snapshot(session, { todos: [] });
	await activity.locator(".omp-todo-list").waitFor({ state: "detached" });
	await files.click();
	await page.locator(".panel-right").getByRole("button", { name: /^(新建文件|New file)$/ }).click();
	const filename = page.locator(".create-file-form input");
	await filename.fill("unfinished.md");
	snapshot({ ...session, isStreaming: true }, { todos: [todo("Keep the form")] });
	await activity.getByText("Keep the form", { exact: true }).waitFor({ state: "attached" });
	await frame();
	assert(await activity.isHidden());
	assert.equal(await files.getAttribute("aria-expanded"), "true");
	assert.equal(await filename.inputValue(), "unfinished.md");
	assert(await filename.evaluate(node => node === document.activeElement));
	assert(!sent.some(msg => msg.type === "prompt" || msg.type === "omp_set_todos"));
});
console.log("PASS live checklists reveal once, preserve typing and respect manual dismissal and session boundaries");
