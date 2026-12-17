import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { contrastRatios } from "./lib/contrast.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";

const root = mkdtempSync(join(tmpdir(), "code-workspace-"));
const cwd = join(root, "pi-harness");
mkdirSync(join(cwd, "code"), { recursive: true });
mkdirSync("tests/scratch", { recursive: true });
const source = `# Sample script with a long line to test horizontal scrolling.
import math
import torch

def causal_attention(x, weights):
    """x: [batch, sequence, features]"""
    q, k, v = (x @ weight for weight in weights)
    scores = q @ k.transpose(-2, -1) / math.sqrt(q.size(-1))
    return scores.softmax(dim=-1) @ v

def verify_attention():
    generator = torch.Generator().manual_seed(0)
    x = torch.randn(2, 4, 8, dtype=torch.float64)
    weights = [torch.randn(8, 8) for _ in range(3)]
    out = causal_attention(x, weights)
    print("PASS: attention shape", tuple(out.shape))
`;
writeFileSync(join(cwd, "code/attention_demo.py"), source);
writeFileSync(join(cwd, "code/autograd_demo.py"), "import torch\nx = torch.tensor(1.0)\n");
writeFileSync(join(cwd, "README.md"), "# 学习计划\n");
writeFileSync(join(cwd, "large.py"), 'print("hello")\n'.repeat(1000));
writeFileSync(join(cwd, "docker-compose.yml"), '# Local server\nservices:\n  pi-harness:\n    image: pi-harness:latest\n    ports:\n      - "127.0.0.1:8787:8787"\n');

let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(root, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
	page.setDefaultTimeout(12000);
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.goto("http://127.0.0.1:" + server.port);
	await page.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	const modal = page.locator("dialog.code-workspace[open]");
	const tree = modal.locator(".code-workspace-tree");
	const toggle = modal.locator(".code-workspace-control").first();
	const editor = modal.locator(".fp-editor");
	const more = modal.locator(".fp-more");
	const codeTheme = more.locator("select");
	const current = path => tree.locator('[data-tree-node="' + path + '"][aria-current=page]').waitFor();
	const tab = name => modal.locator("nav button", { hasText: name });
	const select = name => tree.locator("button.file-name", { hasText: name }).click();
	const waitForText = text => page.waitForFunction(value => document.querySelector(".code-workspace .fp-editor")?.value.includes(value), text);
	const theme = value => page.evaluate(theme => {
		document.documentElement.dataset.theme = theme;
		document.documentElement.dataset.appearance = theme === "graphite" ? "dark" : "light";
	}, value);
	const background = () => modal.locator(".fp-code-editor, .fp-code").evaluate(node => getComputedStyle(node).backgroundColor);
	const checkContrast = async selector => {
		const samples = await contrastRatios(page, ".code-workspace " + selector);
		for (const sample of samples) assert(sample.ratio >= 4.5, JSON.stringify(sample));
	};
	const checkGeometry = () => modal.evaluate(node => {
		const first = node.querySelector(".fp-edit-text, .fp-code-text");
		const view = node.querySelector(".fp-code-editor, .fp-code");
		const box = first.getBoundingClientRect(), rect = view.getBoundingClientRect();
		const style = getComputedStyle(first);
		return [box.left - rect.left, box.top - rect.top, style.fontSize, style.lineHeight, style.tabSize];
	});
	await page.locator('.workspace-files-toggle').click();
	await page.locator('[data-tree-node="docker-compose.yml"]').click();
	await waitForText("services:");
	await current("docker-compose.yml");
	assert.equal(await background(), "rgb(255, 255, 255)");
	for (const name of ["graphite", "mist", "sage", "oat", "warm"]) {
		await theme(name);
		assert.equal(await background(), await modal.locator(".fp-title-row").evaluate(node => getComputedStyle(node).backgroundColor), name);
		await checkContrast(".fp-code-ink :is(.hljs-comment, .hljs-attr, .hljs-string, .fp-edit-number, .fp-edit-text)");
		await checkContrast(".code-workspace-tree :is(.file-name-text, .file-dir-main)");
		assert.equal(await modal.locator(".fp-title-row").evaluate(el => el.scrollWidth <= el.clientWidth), true);
	}
	const editing = await checkGeometry();
	assert.deepEqual(editing, await editor.evaluate(node => {
		const style = getComputedStyle(node);
		return [parseFloat(style.paddingLeft), parseFloat(style.paddingTop), style.fontSize, style.lineHeight, style.tabSize];
	}));
	await modal.getByRole("button", { name: "只读", exact: true }).click();
	await modal.locator(".fp-code").waitFor();
	assert.deepEqual(await checkGeometry(), editing);
	await checkContrast(".fp-code :is(.hljs-comment, .hljs-attr, .hljs-string, .fp-num)");
	await modal.getByRole("button", { name: "编辑", exact: true }).click();
	await editor.waitFor();

	await more.locator("summary").click();
	assert.equal(await codeTheme.inputValue(), "workspace");
	await codeTheme.selectOption("dark");
	const dark = await background();
	assert.notEqual(dark, "rgb(255, 255, 255)");
	await checkContrast(".fp-code-ink :is(.hljs-comment, .hljs-string, .hljs-attr, .fp-edit-text)");
	await theme("graphite");
	await codeTheme.selectOption("light");
	assert.equal(await background(), "rgb(255, 255, 255)");
	await page.emulateMedia({ colorScheme: "light" });
	await codeTheme.selectOption("system");
	assert.equal(await background(), "rgb(255, 255, 255)");
	await page.emulateMedia({ colorScheme: "dark" });
	assert.equal(await background(), dark);
	await theme("warm");
	await codeTheme.selectOption("workspace");
	assert.equal(await background(), "rgb(255, 255, 255)");
	assert.equal(await page.evaluate(() => localStorage.getItem("pi-harness:code-theme")), null);
	await page.keyboard.press("Escape");
	assert.equal(await more.evaluate(node => node.open), false);
	assert(await modal.isVisible());
	await more.locator("summary").click();
	await editor.click();
	assert.equal(await more.evaluate(node => node.open), false);
	await page.keyboard.press("Escape");
	await modal.waitFor({ state: "detached" });

	await page.locator('.file-dir-main', { hasText: "code" }).click();
	await page.locator('button.file-name', { hasText: "attention_demo.py" }).click();
	await waitForText("causal_attention");
	await current("code/attention_demo.py");
	await checkContrast(".fp-code-ink :is(.hljs-keyword, .hljs-title, .hljs-number)");
	await select("autograd_demo.py");
	await waitForText("tensor");
	await tab("attention_demo.py").click();
	await waitForText("causal_attention");
	await editor.fill(source + "# saved\n");
	await tab("attention_demo.py").click();
	await select("attention_demo.py");
	assert.equal(await modal.locator(".fp-leave").count(), 0);
	await select("autograd_demo.py");
	await modal.locator(".fp-leave").getByRole("button", { name: "取消", exact: true }).click();
	assert((await editor.inputValue()).includes("# saved"));
	await current("code/attention_demo.py");
	await select("autograd_demo.py");
	await modal.getByRole("button", { name: "保存后继续", exact: true }).click();
	await waitForText("tensor");
	assert(readFileSync(join(cwd, "code/attention_demo.py"), "utf8").includes("# saved"));
	await tab("attention_demo.py").click();
	await waitForText("causal_attention");
	await page.screenshot({ path: "tests/scratch/code-workspace-desktop.png" });
	await page.keyboard.press("Control+p");
	await modal.locator(".cs-modal").waitFor();
	await page.keyboard.press("Escape");
	await modal.locator(".cs-modal").waitFor({ state: "detached" });
	assert(await modal.isVisible());
	await modal.getByRole("button", { name: "最大化", exact: true }).click();
	assert(await modal.evaluate(node => node.getBoundingClientRect().width === innerWidth));
	await modal.getByRole("button", { name: "还原", exact: true }).click();
	await select("README.md");
	await page.locator("dialog.wiki-document-dialog").waitFor();
	assert.equal(await modal.count(), 0);
	await page.locator(".wiki-modal-header").getByRole("button", { name: "关闭", exact: true }).click();
	await page.locator("button.file-name", { hasText: "attention_demo.py" }).click();
	await editor.waitFor();

	await page.setViewportSize({ width: 390, height: 844 });
	await tree.waitFor({ state: "hidden" });
	await toggle.click();
	await tree.waitFor();
	assert(await tree.evaluate(el => el.contains(document.activeElement)));
	assert(await editor.evaluate(el => Boolean(el.closest("[inert]"))));
	await page.keyboard.press("Escape");
	await tree.waitFor({ state: "hidden" });
	assert(await toggle.evaluate(el => el === document.activeElement));
	assert(await editor.evaluate(el => !el.closest("[inert]")));
	assert(await modal.isVisible());
	await editor.evaluate(el => { el.scrollLeft = 120; el.dispatchEvent(new Event("scroll", { bubbles: true })); });
	assert.equal(await modal.locator(".fp-code-paint").evaluate(el => el.scrollLeft), 120);
	await editor.evaluate(el => { el.scrollLeft = 0; el.dispatchEvent(new Event("scroll", { bubbles: true })); });
	await page.screenshot({ path: "tests/scratch/code-workspace-mobile.png" });
	await editor.fill("unsaved");
	await page.setViewportSize({ width: 320, height: 640 });
	assert(await modal.locator(".fp-title-row").evaluate(el => el.scrollWidth <= el.clientWidth));
	await page.keyboard.press("Escape");
	await modal.getByRole("button", { name: "放弃修改", exact: true }).click();
	await modal.waitFor({ state: "detached" });

	await page.setViewportSize({ width: 1280, height: 840 });
	await page.evaluate(() => localStorage.setItem("pi-harness:lang", "en"));
	await page.reload();
	await page.locator('.workspace-files-toggle').click();
	await page.locator('[data-tree-node="large.py"]').click();
	await waitForText("hello");
	for (let i = 0; i < 10; i++) {
		await more.locator("summary").click();
		await more.getByRole("button", { name: "Increase font size" }).click();
	}
	const zoomed = await checkGeometry();
	assert.equal(parseFloat(zoomed[2]), 2 * parseFloat(editing[2]));
	const gap = await modal.locator('.fp-edit-line[data-line="1000"]').evaluate(line => {
		const number = document.createRange();
		number.selectNodeContents(line.querySelector(".fp-edit-number"));
		return line.querySelector(".fp-edit-text").getBoundingClientRect().left - number.getBoundingClientRect().right;
	});
	assert(gap >= 10, "four-digit line numbers must not overlap code at 200%");
	assert(Math.abs(zoomed[0] - await editor.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft))) < 1);
	await modal.getByRole("button", { name: "Read only", exact: true }).click();
	await modal.locator(".fp-code").waitFor();
	assert.deepEqual(await checkGeometry(), zoomed);
	await modal.getByRole("button", { name: "Edit", exact: true }).click();
	await editor.fill("draft");
	await page.setViewportSize({ width: 320, height: 640 });
	await more.locator("summary").click();
	await more.getByRole("combobox", { name: "Code file colors" }).waitFor();
	assert(await more.locator(".fp-more-actions").evaluate(el => {
		const rect = el.getBoundingClientRect();
		return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth;
	}), "English file actions must fit next to the save button at 320px");
	assert.deepEqual(errors, []);
	console.log("PASS code workspace: five themes, overrides, syntax contrast, line geometry, nested files, drafts, search and mobile drawer");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
