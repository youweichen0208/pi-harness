import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { projectedPi, withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";
import { openPanelShortcut, openWorkbenchView } from "./lib/workbench-navigation.mjs";

await withSnapshotBrowser([["web", 1440, "en"], ["darwin", 1280, "zh", "graphite"]], async ({
	page, base, sent, respond, emit, pin, lang, width,
}) => {
	const fileCard = page.locator('.drawer-right [data-pane="files"]');
	const files = fileCard.locator(".tree-root");
	const fileToggle = fileCard.locator(".pane-toggle");
	const showFiles = () => openPanelShortcut(page, "files");
	assert.deepEqual(await page.locator(".pane-toggle").allTextContents(), [lang === "en" ? "Files" : "文件"]);
	assert.equal(await page.locator('.drawer-right [data-pane="tasks"], .drawer-left [data-pane="files"], .right-panel-tabs').count(), 0);
	await showFiles();
	await files.waitFor();
	const rect = await fileCard.boundingBox();
	assert.equal(rect.width, Math.min(width / 4, 340) - 21);
	assert(rect.height >= (await page.locator(".drawer-right").boundingBox()).height - 30, "file tree fills the right column");
	assert.equal(Math.round(width - rect.x - rect.width), 12);
	assert.equal(await fileToggle.getAttribute("aria-expanded"), "true");
	assert.equal(await fileCard.locator(".pane-overview, .overview-back").count(), 0, "file tree opens directly");
	const nav = page.locator(".unified-nav");
	assert.deepEqual(await nav.locator("[data-nav-id]").evaluateAll(buttons => buttons.slice(0, 5).map(b => b.dataset.navId)),
		["chat", "knowledge", "plugins", "skills", "playground"]);
	const settings = nav.locator(".nav-settings");
	assert.equal(await nav.locator(".workspace-files-toggle, .workspace-tasks-toggle").count(), 1);
	assert.equal(await page.locator(".drawer-left .topbar-more, #sidebar-settings-slot, .sidebar-footer").count(), 0);
	assert.equal(await settings.getAttribute("title"), lang === "en" ? "Settings" : "设置");
	assert.equal(sent.some(m => m.type === "terminal_create"), false);

	const docs = ["walkthrough.md", "guide.md", "notes.txt", "reference.md", "intro.md"];
	for (const path of [...docs, "release-notes.md"]) {
		await writeFile(join(base.cwd, path), "# Highlights\n\n" + (path === "release-notes.md" ? "Project document" : path));
	}
	const edits = docs.map((path, n) => ({ type: "toolCall", name: "write", id: "file-" + n, argumentsText: JSON.stringify({ path, content: "# " + path + "\n" }) }));
	const messages = [
		{ role: "user", id: "u0", content: [{ type: "text", text: "Create documents" }] },
		{ role: "assistant", id: "docs", content: edits },
		...edits.map(tool => ({ role: "toolResult", toolName: tool.name, id: "result-" + tool.id, toolCallId: tool.id, content: [] })),
		{ role: "user", id: "u1", content: [{ type: "text", text: "Draft notes" }] },
		{ role: "assistant", id: "a1", content: [{ type: "toolCall", name: "edit", id: "e1", argumentsText: '{"path":"release-notes.md"}' }] },
		{ role: "toolResult", id: "result", toolCallId: "e1", toolName: "edit", content: [], details: { diff: "-1 old\n+1 Highlights\n+2 Project document" } },
		{ role: "user", id: "u2", content: [{ type: "text", text: "Thanks" }] },
	];
	let rev = base.rev + 1;
	const show = (state) => emit({ type: "snapshot", state: {
		...base, rev: ++rev, sessionFile: "fixture.jsonl", messages, isStreaming: false,
		...projectedPi(base), ...state,
	} });
	show();
	await fileCard.locator(".tree-controls > button").click();
	await fileCard.locator(".tree-review .change-counts").waitFor();
	assert.equal(await fileCard.locator(".tree-review .change-counts").textContent(), "+2−1");
	await fileCard.locator(".tree-review").click();
	assert.equal(await page.locator(".changes-turn select").inputValue(), "u1");
	await page.locator(".changes-toolbar > button").last().click();
	await showFiles();
	await files.waitFor();
	assert.equal(await fileToggle.getAttribute("aria-expanded"), "true");
	assert.deepEqual(await fileCard.boundingBox(), rect);
	await files.click();
	await fileToggle.click();
	assert(await files.isHidden());
	await fileToggle.click();
	await files.waitFor();
	assert.equal(await fileCard.locator(".overview-back").count(), 0);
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
	show({ ...projectedPi(base), runtime: { ...base.runtime, ready: false } });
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

	await page.setViewportSize({ width: 960, height: 420 });
	await showFiles();
	const handle = page.locator(".resize-right");
	for (let i = 0; i < 5; i++) await handle.press("ArrowRight");
	const fits = el => el.scrollWidth <= el.clientWidth + 1;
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
console.log("PASS file menu review, plugins, skills, menus and terminal");
