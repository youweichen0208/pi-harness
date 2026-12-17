// Same renderer, two desktop bridges. Native OS metrics are collected separately
// by windows-rendering-test and compared in verify-rendering.yml.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { writeProfile } from "./lib/omp-profile.mjs";
import { openPanelShortcut, openRuntimeSettings, openWorkbenchView } from "./lib/workbench-navigation.mjs";

const layouts = [
	[1440, "zh", "warm", 1], [1440, "en", "graphite", 1.25],
	[1000, "zh", "graphite", 1.5], [800, "en", "warm", 2],
].flatMap(layout => ["darwin", "win32"].map(platform => [platform, ...layout]));
const output = process.env.PI_RENDER_OUTPUT;
if (output) await mkdir(output, { recursive: true });
let mac;
await withSnapshotBrowser(layouts, async ({ page, snapshot, pin, respond, platform, width, lang, theme }) => {
	const dpr = await page.evaluate(() => devicePixelRatio);
	const report = {};
	const compare = async (name, selectors) => {
		for (const selector of selectors) await page.locator(selector).first().waitFor();
		await page.mouse.move(0, 0);
		report[name] = await page.evaluate(async selectors => {
			await document.fonts.ready;
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			const properties = ["color", "backgroundColor", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "borderRadius", "padding", "columnGap"];
			return Object.fromEntries(selectors.map(selector => {
				const el = document.querySelector(selector);
				const css = getComputedStyle(el);
				const { x, y, width, height } = el.getBoundingClientRect();
				return [selector, { x, y, width, height, ...Object.fromEntries(properties.map(key => [key, css[key]])) }];
			}));
		}, selectors);
		if (output) await page.screenshot({ path: join(output, `${platform}-layout-${width}-${dpr}-${name}.png`) });
	};
	const common = [".topbar", ".project-panel-toggle", ".unified-nav", ".nav-settings", ".inputbox", ".inputbox textarea", ".inputbox .btn.send"];
	assert(await page.locator(".right-files-pane").isHidden() && await page.locator(".activity-panel").isHidden());
	await compare("welcome", [...common, ".welcome-motto", ".workspace-files-toggle", ".workspace-tasks-toggle"]);
	await openPanelShortcut(page, "files");
	await compare("files", [".right-files-pane", ".tree-search", '[data-tree-node="README.md"]']);
	await page.keyboard.press("Escape");
	await openPanelShortcut(page, "tasks");
	await page.locator('.activity-panel [data-section="todos"]:focus').waitFor();
	await compare("tasks", [".activity-panel", '.activity-panel [role="status"]', '[data-section="todos"] h3']);
	await page.keyboard.press("Escape");
	snapshot({ messages: [
		{ id: "user", role: "user", content: [{ type: "text", text: "比较字号与行距 Typography 123" }] },
		{ id: "reply", role: "assistant", content: [{ type: "text", text: "## 桌面布局 Renderer\n\n检查中英文混排与字体。Measure line wraps and text size.\n\n```js\nconst label = '测试';\n```" }] },
	] });
	await compare("chat", [...common, ".msg-assistant h2", ".msg-assistant p", ".msg-assistant pre code"]);
	// Pixel checks catch fractional compositor offsets that DOM bounds miss.
	report.pixels = {};
	for (const selector of [".msg-assistant .msg-text .md", ".project-panel-toggle"]) {
		const pixels = await page.locator(selector).first().screenshot({ animations: "disabled" });
		report.pixels[selector] = createHash("sha256").update(pixels).digest("hex");
	}
	await openRuntimeSettings(page);
	await compare("settings", [".settings-modal", ".settings-tab.active", ".settings-tab.active .settings-tab-label"]);
	await page.keyboard.press("Escape");
	await page.locator(".settings-modal").waitFor({ state: "hidden" });
	await openPanelShortcut(page, "models");
	await compare("models", [".setup-modal", ".model-catalog-head", ".model-id-row .model-test-button", ".model-protocols label", ".model-key input", ".model-form-actions .primary"]);
	await page.keyboard.press("Escape");
	await page.locator(".setup-modal").waitFor({ state: "hidden" });

	pin({ type: "plugins", epoch: 1, plugins: [{ id: "preview", name: "Preview", description: "Open a document" }] });
	pin({ type: "slash_commands", commands: [{ name: "skill:review", source: "skill", description: "Review changes" }] });
	for (const id of ["plugins", "skills"]) {
		await openWorkbenchView(page, id);
		await compare(id, [".resource-menu", width <= 900 ? ".workspace-tools .fluid-drawer-grip" : ".resource-heading", ".resource-search input", ".resource-row", ".resource-row strong"]);
		await page.keyboard.press("Escape");
		await page.locator(".resource-menu").waitFor({ state: "hidden" });
	}
	respond("terminal_create", () => {});
	await openWorkbenchView(page, "terminal");
	await compare("terminal", [".term-tabs-block", ".term-tab-main", ".term-new-row", ".term-main"]);
	await page.locator(".workspace-tools.open :is(.tool-panel-hide, .fluid-drawer-close)").click();
	await page.locator(".terminal-view").waitFor({ state: "hidden" });
	await openWorkbenchView(page, "notes");
	await compare("notes", [".notes-empty", ".notes-empty h2", ".notes-empty button"]);
	await openWorkbenchView(page, "playground");
	await page.locator('.pg-studio[data-save-state="saved"]').waitFor();
	await page.locator(".scratch-language-status:not(.loading)").waitFor({ state: "attached", timeout: 30000 });
	const editor = [".pg-studio .scratch-head", ".pg-heading h2", ".pg-files .btn[aria-pressed=true]", ".cm-line", "#pg-cases-tab", ".scratch-code-foot"];
	if (await page.locator(".pg-shortcut").first().isVisible()) editor.push(".pg-shortcut kbd", ".pg-shortcut + .pg-shortcut kbd");
	await compare("playground", editor);
	// No need to discover any host configuration for the empty inventory.
	respond("node_request", () => {});
	await openWorkbenchView(page, "nodes");
	await compare("nodes", [".node-overview-heading h2", ".node-entry-options", ".node-entry-options > button"]);
	await page.locator(".node-entry-options > button").first().click();
	await compare("ssh", [".node-ssh-modal", ".node-modal-heading h2", ".node-ssh-modal input", ".node-ssh-modal button[type=submit]"]);
	if (width === 1440 && lang === "zh") {
		// CSS zoom exercises the same fractional border snapping as native Windows DPI.
		const heights = await page.locator(".node-ssh-modal").evaluate(form =>
			[1, 1.25, 1.5].map(scale => {
				form.style.zoom = String(scale);
				return form.offsetHeight;
			}));
		assert(Math.max(...heights) - Math.min(...heights) <= 1, "SSH dialog height at 100/125/150%: " + heights);
	}
	if (output) await writeFile(join(output, `${platform}-layout-${width}-${dpr}.json`), JSON.stringify(report, null, 2));
	if (platform === "darwin") mac = report;
	else {
		for (const name of Object.keys(mac)) assert.deepEqual(report[name], mac[name], `${width}px @${dpr} ${theme} ${lang} desktop ${name}`);
		console.log(`PASS identical desktop geometry, typography and rendered prose: ${width}px @${dpr} ${theme} ${lang}, ${Object.keys(mac).length - 1} views`);
	}
}, async root => {
	// Keep runtime-created files out of the project tree on the first launch.
	const project = join(root, "pi-harness");
	await mkdir(join(project, "src"), { recursive: true });
	await writeFile(join(project, "README.md"), "# pi-harness\n");
	writeProfile(join(root, "home"), { providers: {} });
	return { PI_WEB_CWD: project };
});
