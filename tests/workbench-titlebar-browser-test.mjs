import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";

await withSnapshotBrowser([["web", 1728, "zh"], ["win32", 1200, "en", "graphite"]], async ({ page, base, pin, snapshot, lang, sent }) => {
	const { cwd, conversationId: id } = base;
	const sessionFile = base.sessionFile || cwd + "/chat.jsonl";
	const name = lang === "zh" ? "调整工作台导航" : "Update workspace navigation";
	const label = page.locator(".conversation-title-button");
	const nav = page.locator(".unified-nav");
	const draft = page.locator(".inputbar textarea:visible");
	const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	const rename = (title, firstMessage = "Original request") => pin({ type: "sessions", cwd, sessions: [
		{ path: sessionFile, name: title, firstMessage, messageCount: 1, modified: 100, created: 100 },
	] });
	snapshot({ sessionFile, messages: [{ id: "q", role: "user", content: [{ type: "text", text: "Original request" }] }] });
	pin({ type: "conversations", activeId: id, conversations: [{ id, cwd, sessionFile, title: "Original request", messageCount: 1, isStreaming: false }] });
	pin({ type: "project_workspaces", catalog: { revision: 1, workspaces: [
		{ id: "demo", name: "Demo", paths: [cwd], projectNames: { [cwd]: "Orchard" } },
	] } });
	// The Pi workbench can send the same generated preview in both fields.
	const oldTitle = '<skill name="review" location="/home/example/.pi/skills/review/SKILL.md">';
	rename(oldTitle, oldTitle);
	await frame();
	assert.equal(await label.innerText(), "review", "legacy skill paths stay out of the titlebar");
	rename(name);
	await draft.fill("Keep this draft");
	await frame();
	assert.equal(await label.innerText(), name, "the current chat uses the saved session name");
	assert.equal(await page.locator(".header-project").innerText(), "Orchard");
	await label.click();
	await page.locator(".session-tree-panel > header button").click();
	await page.locator(".topbar-search").click();
	await page.locator(".gs-modal input").first().waitFor();
	await page.keyboard.press("Escape");
	await page.locator(".topbar-search:focus").waitFor();
	const right = await nav.boundingBox();
	rename(name.repeat(25));
	await page.waitForFunction(value => document.querySelector(".conversation-title-button strong").textContent === value, name.repeat(25));
	await frame();
	assert.deepEqual(await nav.boundingBox(), right, "long names truncate without shifting the tool buttons");
	assert(await page.locator(".header-project").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "the short project name is still readable");
	assert(await label.locator("strong").evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"));
	await openWorkbenchView(page, "notes");
	await nav.locator('[data-nav-id=notes][aria-current=page]').waitFor();
	await openWorkbenchView(page, "chat");
	await label.waitFor();
	assert.equal(await draft.inputValue(), "Keep this draft");
	assert(!sent.some(message => message.type === "prompt"));
});
console.log("PASS project, session rename, tree, search, long title, tool positions and retained draft");
