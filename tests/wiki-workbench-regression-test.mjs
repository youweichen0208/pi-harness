// Exercise the actual Wiki window with a disposable library and a local model profile.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";

const base = mkdtempSync(join(tmpdir(), "wiki-regression-"));
const cwd = join(base, "library");
mkdirSync(cwd);
const file = name => join(cwd, name);
const read = name => readFileSync(file(name), "utf8");
writeFileSync(file("README.md"), "# Guide\n\nOriginal.\n");
writeFileSync(file("next.md"), "# Next\n\nDestination.\n");
symlinkSync("README.md", file("alias.md"));
writeFileSync(file("manifest.json"), JSON.stringify({ kind: "pi-harness-knowledge", version: 1, evidenceDirectory: "evidence" }));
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
	await editable("Guide");

	const hold = Promise.withResolvers();
	const delaySwitch = async route => {
		if (route.request().postDataJSON().action === "chat-document") await hold.promise;
		await route.continue();
	};
	await page.route("**/api/wiki", delaySwitch);
	await editor.locator("p").first().click();
	await page.keyboard.press("End");
	const cdp = await page.context().newCDPSession(page);
	await editor.locator("p").first().evaluate(el => {
		const data = new DataTransfer();
		data.setData("text/plain", "粘贴段落");
		el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
	});
	await cdp.send("Input.imeSetComposition", { text: "qiehuan", selectionStart: 7, selectionEnd: 7 });
	await cdp.send("Input.imeSetComposition", { text: "切换前", selectionStart: 3, selectionEnd: 3 });
	const switching = page.waitForRequest(r => r.url().endsWith("/api/wiki") && r.postDataJSON().action === "chat-document");
	await row("next.md").click();
	await switching;
	try {
		assert.match(read("README.md"), /粘贴段落切换前/);
		await row("alias.md").evaluate(el => el.click());
		assert.equal(await page.locator(".wiki-breadcrumb b").innerText(), "README.md");
		assert.equal(await editor.evaluate(node => node.isContentEditable), false, "previous document must stop accepting edits during navigation");
		await editor.locator("p").first().click();
		await page.keyboard.insertText("late input");
		assert.doesNotMatch(await editor.innerText(), /late input/);
	} finally {
		hold.resolve();
	}
	await editable("Next");
	await page.unroute("**/api/wiki", delaySwitch);
	assert.equal(read("next.md"), "# Next\n\nDestination.\n");
	await row("README.md").click();
	await editable("Guide");
	assert.match(await editor.innerText(), /切换前/);
	await row("alias.md").click();
	await page.locator(".wiki-readonly").filter({ hasText: "README.md" }).waitFor();
	assert.equal(await editor.evaluate(node => node.isContentEditable), false);
	await row("manifest.json").click();
	await page.locator(".wiki-readonly").filter({ hasText: "导入清单" }).waitFor();
	assert.equal(await page.locator(".wiki-readonly button").isEnabled(), true);
	await row("README.md").click();
	await editable("Guide");
	assert.deepEqual(errors, []);
	console.log("PASS Wiki guarded navigation and draft persistence");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 6 });
}
