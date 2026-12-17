// Exercise the actual Wiki window with a disposable library and a local model profile.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";

const base = mkdtempSync(join(tmpdir(), "wiki-headings-"));
const cwd = join(base, "library");
mkdirSync(cwd);
const file = name => join(cwd, name);
const read = name => readFileSync(file(name), "utf8");
const docs = [
	["README.md", "# 博客\n\n[目标](./yaml.md)\n", "博客", "一级标题", "# 改好\n\n[目标](./yaml.md)\n"],
	["yaml.md", "---\ntitle: 说明\ntags: [abc]\n---\n\n正文\n", "说明", "YAML 标题", "---\ntitle: 改好\ntags: [abc]\n---\n\n正文\n"],
	["same.markdown", "---\r\ntitle: '重复'\r\n---\r\n\r\n# 重复\r\n\r\n正文\r\n", "重复", "YAML 标题", "---\r\ntitle: '改好'\r\n---\r\n\r\n# 重复\r\n\r\n正文\r\n"],
	["split.md", "---\ntitle: 优先\n---\n\n# 正文\n", "优先", "一级标题", "---\ntitle: 优先\n---\n\n# 改好\n"],
	["new.md", "[[README]]\n", "new", "文件名", "# 改好\n\n[[README]]\n"],
];
for (const [path, text] of docs) writeFileSync(file(path), text);
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(base, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const main = await browser.newPage({ viewport: { width: 1440, height: 960 } });
	const errors = [];
	main.context().on("weberror", event => errors.push(event.error().message));
	await main.goto("http://127.0.0.1:" + server.port);
	await main.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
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
	const trigger = page.getByRole("button", { name: "编辑标题", exact: true });
	const dialog = page.getByRole("dialog", { name: "编辑标题" });
	for (const [path, original, title, source, updated] of docs) {
		if (path !== "README.md") await row(path).click();
		await editable(title);
		await trigger.press("Enter", { timeout: 2000 });
		await dialog.getByRole("textbox").fill("取消");
		await page.keyboard.press("Escape");
		assert.equal(read(path), original);
		assert(await trigger.evaluate(node => node === document.activeElement));
		await trigger.click();
		await dialog.getByText(source, { exact: true }).click();
		await dialog.getByRole("textbox").fill("改好");
		await dialog.getByRole("button", { name: "保存" }).click();
		await dialog.waitFor({ state: "hidden" });
		const expected = path === "split.md" ? title : "改好";
		await editable(expected);
		await page.keyboard.press("ControlOrMeta+s");
		await page.locator(".wiki-save-status.saved").waitFor();
		assert.equal(read(path), updated);
		assert.equal(new URL(page.url()).searchParams.get("doc"), path);
		await page.reload();
		await editable(expected);
		if (path === "same.markdown") assert.equal(await editor.locator("h1").innerText(), "重复");
	}
	assert.deepEqual(errors, []);
	console.log("PASS choosing and editing Wiki title sources, preserving path, CRLF, other headings and links");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 6 });
}
