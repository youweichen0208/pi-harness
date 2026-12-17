// Exercise the actual Wiki window with a disposable library and a local model profile.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";

const base = mkdtempSync(join(tmpdir(), "wiki-layout-"));
const cwd = join(base, "library");
mkdirSync(cwd);
const file = name => join(cwd, name);
const note = "# VuePress 个人博客\n\n" + "这是一个段落。".repeat(64)
	+ "\n\n```text\n" + "long line ".repeat(40) + "\n```\n\n"
	+ Array.from({ length: 140 }, (_, index) => "## 第 " + (index + 1) + " 节\n\n" + "正文".repeat(100)).join("\n\n") + "\n";
writeFileSync(file("README.md"), note);
writeFileSync(file("settings.json"), "{}\n");
writeFileSync(file("sample.ts"), "export const number = 42;\n");
for (let i = 0; i < 200; i++) writeFileSync(file("topic-" + String(i).padStart(3, "0") + ".md"), "# Topic " + i + "\n\nTopic body.\n");
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(base, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const main = await browser.newPage({ viewport: { width: 1440, height: 960 } });
	const errors = [];
	main.context().on("weberror", event => errors.push(event.error().message));
	await main.goto("http://127.0.0.1:" + server.port);
	await main.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	await main.locator(".workspace-files-toggle").click();
	const popup = main.waitForEvent("popup");
	await openKnowledge(main, cwd, "README.md");
	const page = await popup;
	page.setDefaultTimeout(10000);
	await page.setViewportSize({ width: 1440, height: 960 });
	const editor = page.locator(".wiki-prose .fp-rich-document");
	const row = name => page.locator('.wiki-tree-main[title="' + name + '"]');
	const editable = title => page.waitForFunction(title =>
		document.querySelector(".wiki-document-heading h1")?.textContent === title &&
		document.querySelector(".wiki-prose .fp-rich-document")?.isContentEditable, title);
	await editable("VuePress 个人博客");
	const button = name => page.getByRole("button", { name, exact: true });
	const scroll = page.locator(".wiki-scroll");
	const outline = page.locator(".wiki-outline-aside");
	const tree = page.locator(".wiki-sidebar");
	const outlineToggle = button("大纲");
	const askToggle = page.locator(".wiki-window-header").getByRole("button", { name: "问 pi-harness", exact: true });
	assert.equal(await askToggle.textContent(), "", "the assistant header button is icon-only");
	assert(await askToggle.locator("svg").isVisible());
	assert.equal(await askToggle.getAttribute("title"), "问 pi-harness");
	const treeToggle = button("打开目录");
	const textWidth = () => editor.evaluate(el => Math.round(el.getBoundingClientRect().width));
	const inside = node => node.evaluate(el => {
		const box = el.getBoundingClientRect();
		return box.top >= 0 && box.bottom <= innerHeight && box.width > 0;
	});
	const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	await outline.waitFor();
	assert.equal(await outlineToggle.getAttribute("aria-expanded", { timeout: 1500 }), "true");
	// Use the actual workspace controls as the reference, including the translucent selection fill.
	const style = (tab, selector, key) => tab.locator(selector).first().evaluate((el, key) => getComputedStyle(el)[key], key);
	const selectedRows = [".wiki-tree-row.selected", ".wiki-outline-row.active"];
	await page.locator(".wiki-outline-row.active").waitFor();
	for (const theme of ["mist", "sage", "oat", "graphite", "warm"]) {
		await Promise.all([main, page].map(tab => tab.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
			document.documentElement.dataset.appearance = theme === "graphite" ? "dark" : "light";
		}, theme)));
		await settle();
		for (const [wiki, reference, key] of [
			[".wiki-sidebar", ".compact-navigation", "backgroundColor"],
			[".wiki-ask-toggle", ".compact-workspace-trigger", "backgroundColor"],
			[".wiki-ask-toggle svg", ".workspace-start-create svg", "color"],
			[".wiki-tree .tree-icon-config", ".workspace-file-panel .tree-icon-config", "color"],
		]) {
			assert.equal(await style(page, wiki, key), await style(main, reference, key), theme + " " + wiki);
		}
		const active = await style(main, ".unified-nav button.active", "backgroundColor");
		for (const selector of selectedRows) {
			assert.equal(await style(page, selector, "backgroundColor"), active, theme + " " + selector);
			assert.equal(await style(page, selector, "boxShadow"), "none");
			assert.equal(await style(page, selector, "borderLeftWidth"), "0px");
		}
	}
	await editor.focus();
	assert.equal(await page.locator(".wiki-prose .fp-markdown").evaluate(el => getComputedStyle(el, "::before").content), "none");
	const initial = await textWidth();
	await outlineToggle.click();
	await outline.waitFor({ state: "hidden" });
	assert.equal(await outlineToggle.getAttribute("aria-expanded"), "false");
	assert(await textWidth() > initial + 50);
	await button("专注模式").click();
	assert(!await tree.isVisible() && !await outline.isVisible());
	assert.equal(await button("搜索文件和正文").count(), 1);
	await button("退出专注").click();
	assert(await tree.isVisible() && !await outline.isVisible());
	await outlineToggle.click();
	await outline.waitFor();
	await scroll.evaluate(el => el.scrollTop = el.scrollHeight);
	const endHeading = page.locator('.wiki-outline-link[aria-current]', { hasText: "第 140 节" });
	await endHeading.waitFor();
	await settle();
	assert(await inside(endHeading), "active outline entry should scroll into view");
	await button("专注模式").click();
	assert(!await tree.isVisible() && !await outline.isVisible());
	await button("退出专注").click();
	await endHeading.waitFor();
	assert.equal(await textWidth(), initial);

	for (const width of [1024, 901, 900, 899, 820, 768, 390, 320]) {
		await page.setViewportSize({ width, height: 840 });
		await settle();
		assert.equal(await tree.isVisible(), width > 820, "tree at " + width);
		assert.equal(await outline.isVisible(), false, "outline at " + width);
		assert.equal(await button("搜索文件和正文").count(), 1);
		assert.equal(await outlineToggle.getAttribute("aria-expanded"), "false");
		assert.equal(await page.evaluate(() => [document.documentElement, document.querySelector(".wiki-window-header"), document.querySelector(".wiki-scroll"), document.querySelector(".wiki-unified-toolbar")].every(el => el.scrollWidth <= el.clientWidth + 1)), true, "horizontal overflow at " + width);
		if (width <= 820) assert(await textWidth() >= width - 60, "usable text width at " + width + " is " + await textWidth());
		if (width === 390) assert(await page.locator(".wiki-document-heading h1").evaluate(el => el.offsetHeight < parseFloat(getComputedStyle(el).lineHeight) * 1.5));
	}
	const checkDrawer = async (toggle, panel) => {
		await toggle.focus();
		await page.keyboard.press("Enter");
		await panel.waitFor();
		const dialog = page.locator("dialog[open]");
		assert.equal(await toggle.getAttribute("aria-expanded"), "true");
		for (const key of ["Shift+Tab", "Tab", "Tab"]) {
			await page.keyboard.press(key);
			assert(await dialog.evaluate(el => el.contains(document.activeElement)), "focus stays inside drawer");
		}
		await page.keyboard.press("Escape");
		await panel.waitFor({ state: "hidden" });
		assert(await toggle.evaluate(el => document.activeElement === el));
		assert.equal(await toggle.getAttribute("aria-expanded"), "false");
	};
	await checkDrawer(outlineToggle, outline);
	await checkDrawer(treeToggle, tree);
	const assistant = page.locator(".wiki-assistant");
	await askToggle.click();
	await assistant.waitFor();
	await settle();
	assert.equal(await assistant.locator(".wiki-assistant-header strong").innerText(), "pi-harness");
	const welcome = assistant.locator(".wiki-assistant-welcome");
	const wordmark = welcome.getByRole("img", { name: "pi-harness" });
	assert(await wordmark.isVisible(), "Ask pi-harness shows the chat wordmark before the first message");
	const logo = await wordmark.boundingBox();
	const motto = await welcome.locator(".welcome-motto").boundingBox();
	assert(logo.width > 0 && logo.y + logo.height < motto.y, "wordmark sits above the welcome motto");
	assert(Math.abs(logo.x + logo.width / 2 - motto.x - motto.width / 2) < 1, "welcome is centered");
	assert(await assistant.evaluate(el => el.contains(document.activeElement)), "a fullscreen assistant receives focus");
	for (const key of ["Shift+Tab", "Tab", "Tab"]) {
		await page.keyboard.press(key);
		assert(await page.evaluate(() => !document.activeElement.closest(".wiki-workbench")), "background editor is not focusable behind the assistant");
	}
	await page.keyboard.press("Escape");
	await assistant.waitFor({ state: "hidden", timeout: 1500 });
	await outlineToggle.click();
	await page.locator('.wiki-outline-link[title="第 75 节"]').click();
	await outline.waitFor({ state: "hidden" });
	await page.waitForFunction(() => {
		const rect = [...document.querySelectorAll(".wiki-prose h2")].find(el => el.textContent === "第 75 节")?.getBoundingClientRect();
		return rect && rect.top >= 0 && rect.bottom <= 220;
	});
	await page.setViewportSize({ width: 1440, height: 900 });
	await tree.waitFor();
	await button("搜索文件和正文").click();
	await page.locator(".wiki-search-modal input").fill("topic-189.md");
	await page.locator(".wiki-search-results button", { hasText: "topic-189.md" }).first().click();
	await editable("Topic 189");
	await row("topic-189.md").waitFor();
	assert(await inside(row("topic-189.md")), "selected file revealed even outside first virtual window");
	await row("topic-189.md").focus();
	await page.keyboard.press("Home");
	await page.waitForFunction(() => document.activeElement.title === "README.md");
	await page.keyboard.press("End");
	await page.waitForFunction(() => document.activeElement.title === "topic-199.md");
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("Enter");
	await editable("Topic 198");
	assert.equal(await editor.evaluate(el => el.tabIndex), 0);
	await button("专注模式").click();
	await treeToggle.click();
	await row("topic-198.md").focus();
	await page.keyboard.press("Home");
	await row("sample.ts").click();
	await page.locator(".wiki-document.is-source").waitFor();
	await tree.waitFor({ timeout: 1800 });
	assert(!await page.locator(".wiki-workbench.is-focused").count(), "files with no focus toggle must restore normal layout");
	assert.deepEqual(errors, []);
	console.log("PASS Wiki responsive layout, focus, modal drawers, long outline and keyboard navigation");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 6 });
}
