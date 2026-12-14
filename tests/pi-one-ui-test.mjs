// The OMP settings page lists native tools and profile information.
// Local MCP execution and recovery are exercised by omp-mcp-recovery-test.
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser([["darwin", 950, "zh"], ["darwin", 950, "en"]], async ({ page, snapshot, lang, sent }) => {
	const zh = lang === "zh";
	snapshot({ tools: ["read", "fixture_mcp_lookup"] });
	await page.locator(".topbar-more .chip").click();
	await page.locator(".dd-menu").getByText(zh ? "所有设置" : "All settings", { exact: true }).click();
	const modal = page.locator(".settings-modal");
	await modal.locator(".settings-tab").first().click();
	assert.deepEqual(await modal.locator(".settings-tab").allTextContents(),
		["Oh My Pi", zh ? "系统提示词" : "System prompt", zh ? "外观" : "Appearance"]);
	assert.deepEqual(await modal.locator("li code").allTextContents(), ["read", "fixture_mcp_lookup"]);
	assert.equal(await modal.getByRole("tab", { name: zh ? "生图" : "Images" }).count(), 0);
	await modal.locator(".settings-tab").last().press("Enter");
	await modal.locator(".settings-tab.active").filter({ hasText: zh ? "外观" : "Appearance" }).waitFor();
	assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await page.keyboard.press("Escape");
	await modal.waitFor({ state: "hidden" });
	assert(!sent.some(m => m.type === "prompt"));
});
console.log("PASS Chinese and English OMP settings, MCP inventory and desktop keyboard navigation");
