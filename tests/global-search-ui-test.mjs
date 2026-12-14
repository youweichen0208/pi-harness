// Real search index, file editor and OMP model list. No external model requests.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { workspaceFixture } from "./lib/workbench-navigation.mjs";

const base = mkdtempSync(join(tmpdir(), "pi-web-gsui-"));
const workDir = join(base, "proj");
const source = "export const selectedFromSearch = 137;\n";
let server, browser;
try {
	mkdirSync(join(workDir, "src"), { recursive: true });
	writeFileSync(join(workDir, "src", "alpha-util.ts"), source);
	writeFileSync(join(workDir, "README.md"), "hi");
	server = await startIsolatedHarness({ env: workspaceFixture(join(base, "data"), [workDir]) });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	page.setDefaultTimeout(10000);
	const errors = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.goto("http://127.0.0.1:" + server.port);
	await page.locator(".project-item.active").waitFor();

	const modal = page.locator(".gs-modal");
	await page.keyboard.press("Control+k");
	await modal.locator(".gs-input-row input").fill("util");
	await modal.locator(".gs-item", { has: page.locator(".gs-item-title", { hasText: "alpha-util.ts" }) }).first().click();
	await modal.waitFor({ state: "detached" });
	const code = page.locator("dialog.code-workspace[open]");
	await code.locator(".fp-editor").waitFor();
	assert.equal(await code.locator(".fp-editor").inputValue(), source);
	assert.match(await code.locator(".fp-file-path").innerText(), /alpha-util\.ts/);
	await page.keyboard.press("Escape");
	await code.waitFor({ state: "detached" });

	await page.keyboard.press("Control+k");
	await modal.waitFor();
	await page.keyboard.press("Escape");
	await modal.waitFor({ state: "detached" });

	await page.locator(".input-tools .dropdown").filter({ has: page.locator(".chip-model") }).getByRole("button").first().click();
	const menu = page.locator(".dd-menu-model");
	const input = menu.locator(".dd-search");
	await input.waitFor();
	const fixture = menu.locator(".dd-model-name", { hasText: /unused/i }).first();
	await fixture.waitFor({ timeout: 35000 });
	await input.fill("missing-fixture-93217");
	await fixture.waitFor({ state: "detached" });
	await input.fill("unused");
	await fixture.waitFor();
	assert.deepEqual(errors, []);
	console.log("PASS Ctrl+K file match, editor content, Escape and OMP model filtering");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
