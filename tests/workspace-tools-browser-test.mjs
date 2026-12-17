import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";

const layouts = [["web", 1440, "zh"], ["darwin", 1100, "en", "graphite"], ["win32", 1000, "zh"], ["web", 390, "zh"], ["web", 320, "en"]];
await withSnapshotBrowser(layouts, async ({ page, respond, pin, sent, width, base }) => {
	// Record the transport without running the control keys in a real shell.
	for (const op of ["create", "resize", "replay", "input", "kill", "rename"]) respond("terminal_" + op, () => {});
	const events = op => sent.filter(msg => msg.type === "terminal_" + op);
	const desktop = width > 900;
	if (!desktop) {
		const client = await page.context().newCDPSession(page);
		await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
	}
	const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	const nav = id => page.locator(`.unified-nav [data-nav-id="${id}"]`);
	const tool = page.locator(".workspace-tools");
	const prompt = page.locator(".inputbar textarea.chat-prompt-field");
	const handle = page.locator(".layout > .resize-right");
	const close = tool.locator(".tool-panel-hide, .fluid-drawer-close");
	const open = async id => {
		await openWorkbenchView(page, id);
		await tool.locator(`[data-tool="${id}"]`).waitFor();
		assert.equal(await nav(id).getAttribute("aria-expanded"), "true");
		assert.equal(await nav("chat").getAttribute("aria-current"), "page");
		assert.equal(await page.locator(".unified-nav [aria-controls=workspace-tool-panel]").count(), 1);
		assert.equal(await tool.getAttribute("role"), desktop ? null : "dialog");
		assert.equal(await handle.isVisible(), desktop);
		if (desktop) {
			const chatBackground = await page.locator(".chat-home").evaluate(el => getComputedStyle(el).backgroundColor);
			const gutterBackground = await tool.locator(".tool-panel-shell").evaluate(el => {
				for (let node = el; node; node = node.parentElement) {
					const bg = getComputedStyle(node).backgroundColor;
					if (bg !== "rgba(0, 0, 0, 0)") return bg;
				}
			});
			assert.equal(gutterBackground, chatBackground, "the dock gutter shares the conversation background");
		}
		assert(await page.locator(".workspace-tasks").isHidden() && await page.locator(".layout > .drawer-right").isHidden());
	};
	const dismiss = async () => {
		await close.click();
		await tool.waitFor({ state: "hidden" });
		assert(await handle.isHidden());
		assert.equal(await prompt.inputValue(), "Unsent draft");
	};
	assert(await tool.isHidden());
	await prompt.fill("Unsent draft");
	pin({ type: "plugins", epoch: 2, plugins: [] });
	const skills = { type: "slash_commands", commands: [{ source: "skill", name: "skill:review", description: "Review a change" }] };
	pin(skills);
	await open("plugins");
	await tool.locator(".resource-footer button:focus").waitFor();
	if (desktop) {
		assert((await tool.boundingBox()).x >= (await prompt.boundingBox()).x + (await prompt.boundingBox()).width);
		await prompt.focus();
		assert(await tool.isVisible(), "editing the conversation must not dismiss a docked panel");
	} else await dismiss();
	await open("skills");
	await tool.locator("input:focus").waitFor();
	assert.equal(await tool.locator(".resource-menu").count(), 1);
	if (desktop) {
		await prompt.focus();
		pin({ ...skills, commands: [...skills.commands, { source: "skill", name: "skill:other" }] });
		await tool.locator(".resource-row").nth(1).waitFor();
		assert(await prompt.evaluate(el => el === document.activeElement), "catalog refresh keeps focus in chat");
		await tool.locator("input").focus();
	}
	await page.keyboard.press("Escape");
	await tool.waitFor({ state: "hidden" });
	assert(await page.locator(".unified-nav :is([data-nav-id=skills], .nav-more):focus").isVisible());
	assert.equal(events("create").length, 0);

	// The pane can mount before its first layout, especially in the mobile drawer.
	const hidden = await page.addStyleTag({ content: ".term-xterm { display: none !important }" });
	await open("terminal");
	const tty = tool.locator(".term-xterm:not(.hidden) .xterm-helper-textarea");
	await tty.waitFor({ state: "attached" });
	await frame();
	assert.equal(events("create").length, 0, "a hidden grid cannot provide the initial shell dimensions");
	assert.equal(events("resize").length, 0, "no resize should precede terminal creation");
	await hidden.evaluate(style => style.remove());
	await page.waitForFunction(() => document.activeElement?.matches(".xterm-helper-textarea"));
	await tty.evaluate(el => el.dataset.original = "true");
	assert.equal(await tool.locator(".compact-workspace-trigger, .project-item, .term-commands").count(), 0);
	await tty.press("Escape");
	await tty.press("Control+d");
	await frame();
	assert(await tool.isVisible() && await page.locator(".changes-panel").isHidden());
	assert(events("input").some(msg => msg.data === "\x1b"));
	assert(events("input").some(msg => msg.data === "\x04"));
	const first = events("create")[0];
	assert.equal(first.workspaceId, base.workspaceId);
	const tab = tool.locator(".term-tab-main").first();
	const rename = tool.locator(".term-tab-rename input");
	await tab.press("F2");
	await rename.fill("Cancel rename");
	await rename.press("Escape");
	await tool.locator(".term-tab-main:focus").waitFor();
	assert.equal(events("rename").length, 0);
	assert(await tool.isVisible(), "Escape cancels rename without dismissing the terminal");
	await tab.dblclick();
	await rename.fill("Server");
	await rename.press("Enter");
	await frame();
	assert.deepEqual(events("rename"), [{ type: "terminal_rename", terminalId: first.terminalId, title: "Server", workspaceId: first.workspaceId }]);
	if (desktop) {
		const before = (await tool.boundingBox()).width;
		await handle.press("ArrowRight");
		assert.equal((await tool.boundingBox()).width, before - 16);
		const expand = tool.locator(".tool-panel-actions button").first();
		await expand.click();
		assert(await handle.isHidden());
		assert(await prompt.evaluate(el => !!el.closest("[inert]")));
		assert((await tool.boundingBox()).width > before);
		await expand.click();
		assert.equal((await tool.boundingBox()).width, before - 16);
		await handle.dblclick();
		assert.equal((await tool.boundingBox()).width, before);
		await open("skills");
		assert(await tool.locator(".terminal-view").isHidden());
		assert.equal(await close.count(), 1);
		await open("terminal");
	}
	await dismiss();
	await open("terminal");
	assert(await tty.evaluate(el => el.dataset.original === "true"), "reopening reuses the xterm instance");
	assert.equal(events("create").length, 1);
	assert.equal(events("kill").length, 0);
	const add = tool.locator(".term-new-row");
	for (let n = 0; n < 7; n++) await add.click();
	await tool.locator(".term-tab").nth(7).waitFor();
	await page.waitForFunction(() => document.querySelector(".term-tab-strip").scrollLeft > 0);
	assert(await tool.locator(".term-tab.active .term-tab-title").evaluate(el => el.scrollWidth <= el.clientWidth),
		"the terminal number remains visible even on small touch screens");
	assert(await add.isVisible() && await close.isVisible(), "multiple tabs do not displace the tools");
	await tool.locator(".term-tab.active .term-tab-close").click();
	await frame();
	assert.equal(events("kill").length, 1, "only an explicit tab close terminates a shell");
	assert.equal(await tool.locator(".term-tab").count(), 7);
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await dismiss();
	assert(!sent.some(msg => msg.type === "prompt" || msg.type === "run_command"));
	if (width !== 1440) return;

	// Server metadata describes existing PTYs. In particular, a command
	// attached by another client must never become a new execution request.
	const shell = { id: "exited", title: "Server", cwd: base.cwd, cols: 80, rows: 24, running: false, exitCode: 0 };
	const task = { ...shell, id: "task", title: "Fixture", running: true, exitCode: null, command: { name: "Fixture", command: "fixture" } };
	const previous = events("create").length;
	respond("run_command", () => {});
	pin({ type: "terminal_list", workspaceId: base.workspaceId, terminals: [shell, task] });
	await open("terminal");
	await tool.locator(".term-tab-title", { hasText: "Fixture" }).waitFor();
	await frame();
	assert.equal(events("create").length, previous, "restoring an exited shell does not replace it");
	assert(events("replay").some(msg => msg.terminalId === "task"));
	assert(!sent.some(msg => msg.type === "run_command"), "restoring a command tab only replays its output");
	await open("plugins");
	const run = () => page.evaluate(() => window.dispatchEvent(new CustomEvent("pi-harness:plugin-run-command",
		{ detail: { title: "Server", command: "fixture" } })));
	await run();
	await tool.locator(".term-tab").nth(2).waitFor();
	await frame();
	const requests = () => sent.filter(msg => msg.type === "run_command");
	assert.equal(requests().length, 1);
	const launched = requests()[0];
	assert.equal(launched.workspaceId, base.workspaceId);
	assert.notEqual(launched.terminalId, shell.id, "a matching title cannot restart a user's shell");
	assert.equal(await tool.locator(".term-tab.active .term-tab-title").innerText(), "Server");
	await open("skills");
	await open("terminal");
	assert.equal(requests().length, 1);
	await run();
	await frame();
	assert.deepEqual(requests().map(msg => msg.terminalId), [launched.terminalId, launched.terminalId]);
	assert.equal(await tool.locator(".term-tab").count(), 3);
});
console.log("PASS shared right panel, focus, terminal controls, live shell retention, resize, mobile and keyboard shortcuts");
