// Regressions for #123-125: file creation, responsive layout and workspace navigation. No model calls.
import { openKnowledge } from "./lib/open-knowledge.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { workspaceFixture } from "./lib/workbench-navigation.mjs";
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
mkdirSync('tests/scratch', { recursive: true });
const base = mkdtempSync(join(tmpdir(), 'issues-layout-'));
const cwd = join(base, "work");
mkdirSync(cwd);
const original = '# 构建日志排查\n\n下面是昨晚的构建日志截图。\n\n![构建日志](shot.png)\n\n## 结论\n\n日志文字很小，需要放大查看。\n';
writeFileSync(join(cwd, 'doc.md'), original);
copyFileSync(join(import.meta.dirname, '../build/icon.png'), join(cwd, 'shot.png'));

let server, browser;
try {
	server = await startIsolatedHarness({ env: workspaceFixture(join(base, "data"), [cwd], { entries: ["chat", "wiki"] }) });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	let page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(10000);
	const errors = []; page.context().on('weberror', error => errors.push(error.error().message));
	await page.goto(`http://127.0.0.1:${server.port}`);
	await page.locator('.conn-dot.ok').first().waitFor({ state: 'attached' });
	const failures = [];
	const check = (name, condition, details) => { if (!condition) failures.push(`${name}: ${JSON.stringify(details)}`); };
	await page.setViewportSize({ width: 1079, height: 869 });
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.locator(".workspace-files-toggle").click();
	await page.screenshot({ path: "tests/scratch/issues-124-narrow.png" });
	const narrow = await page.evaluate(() => {
		const box = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
		return { left: box(".drawer-left"), main: box(".main"), right: box(".drawer-right"), overlays: document.querySelectorAll('[data-fluid-drawer="overlay"]').length };
	});
	check("#124 desktop panels must remain inline at 1079px", narrow.overlays === 0 && narrow.left.left >= 0 && narrow.left.right <= narrow.main.left + 1 && narrow.right.left >= narrow.main.right - 1, narrow);
	await page.setViewportSize({ width: 2560, height: 1392 });
	await page.screenshot({ path: "tests/scratch/issues-124-wide.png" });
	const wide = await page.evaluate(() => {
		const r = document.querySelector(".main").getBoundingClientRect(), input = document.querySelector(".inputbox").getBoundingClientRect();
		return { width: r.width, input: input.width, gap: input.left - r.left };
	});
	check("#124 wide chat follows the centered reading width", wide.width > 840 && Math.round(wide.input) === 840 && Math.abs(2 * wide.gap + wide.input - wide.width) < 2, wide);
	const switcher = page.locator(".compact-workspace-switcher");
	const trigger = switcher.locator(".compact-workspace-trigger");
	await trigger.waitFor();
	assert.equal(await trigger.getAttribute("title"), "Engineering");
	assert.equal(await switcher.getByRole("button").count(), 1, "#125 only the workspace picker is visible");
	await trigger.click();
	assert.equal(await trigger.getAttribute("aria-expanded"), "true");
	await page.keyboard.press("Escape");
	assert.equal(await trigger.getAttribute("aria-expanded"), "false");
	assert(await page.locator(".project-item.active").isVisible(), "the directory remains visible");
	const popup = page.context().waitForEvent('page');
	await openKnowledge(page, cwd, 'doc.md');
	page = await popup;
	await page.setViewportSize({ width: 2560, height: 1392 });
	await page.locator('.wiki-prose .fp-rich-document').waitFor();
	await page.screenshot({ path: "tests/scratch/issues-124-wiki.png" });
	const wiki = await page.evaluate(() => {
		const article = document.querySelector(".wiki-document").getBoundingClientRect(), sidebar = document.querySelector(".wiki-sidebar").getBoundingClientRect();
		return { gap: article.left - sidebar.right, width: article.width };
	});
	check("#124 wiki document stays close to tree", wiki.gap <= 64, wiki);
	const create = page.locator('.wiki-tree-actions .wiki-tree-new');
	check("#123 visible labeled file creation", (await create.innerText()).includes("新建"), await create.innerText());
	await create.hover();
	await create.getByRole("button",{name:/Markdown/}).click();
	await page.locator('.wiki-tree-create-form input').fill('new-note.md');
	await page.locator('.wiki-tree-create-form input').press('Enter');
	await page.waitForFunction(() => new URL(location.href).searchParams.get("doc") === "new-note.md");
	assert.equal(readFileSync(join(cwd, 'new-note.md'), 'utf8'), '');
	await page.reload();
	await page.locator('.wiki-prose .fp-rich-document').waitFor();
	check("new document persists after reload", new URL(page.url()).searchParams.get("doc") === "new-note.md", page.url());
	assert.deepEqual(failures, []);

	assert.deepEqual(errors, []);
	console.log('PASS issue layouts, Wiki file creation and workspace navigation');
} finally {
	if (browser) await browser.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
