import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { historyFixture } from "./lib/omp-history-fixture.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "omp-panel-"));
let browser, harness;
try {
	const cwd = join(root, "project"), owner = "panel-fixture";
	mkdirSync(cwd);
	const env = historyFixture(root, owner, Array.from({ length: 48 }, (_, i) => ({
		cwd, title: "Case " + i, messages: [{ role: "user", content: "Question " + i, timestamp: Date.now() }],
	})));
	writeFileSync(join(env.PI_WEB_DATA_DIR, "project-workspaces.json"), JSON.stringify({
		revision: 1, workspaces: [{ id: "fixture", name: "Workspace", paths: [cwd] }],
	}));
	harness = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: cwd } });
	browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	const page = await browser.newPage({ viewport: { width: 1440, height: 760 } });
	await page.addInitScript(id => sessionStorage.setItem("pi-web-client-id", id), owner);
	await page.goto("http://127.0.0.1:" + harness.port);
	const panel = page.locator(".panel-left .panel-projects");
	const rows = panel.locator(".session-item");
	await rows.last().waitFor({ state: "attached" });
	assert.equal(await rows.count(), 48);
	const header = page.locator(".compact-workspace-trigger");
	assert.equal(await panel.locator(".panel-section-title").count(), 0);
	const before = await header.boundingBox();
	assert(before && before.height > 0);
	const list = panel.locator(".projects-scroll");
	const amount = await list.evaluate(el => {
		el.scrollTop = el.scrollHeight;
		return el.scrollTop;
	});
	assert(amount > 200, "history causes the project list to scroll");
	assert.deepEqual(await header.boundingBox(), before);
	assert(await rows.last().evaluate(row => {
		const parent = row.closest(".projects-scroll");
		return row.getBoundingClientRect().bottom <= parent.getBoundingClientRect().bottom + 1;
	}));
	console.log("PASS 48 OMP sessions scroll below the fixed workspace switcher");
} finally {
	await browser?.close();
	await harness?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
