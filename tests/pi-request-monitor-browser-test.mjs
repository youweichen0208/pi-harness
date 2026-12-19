import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";

const screenshotDir = process.env.PI_RM_SCREENSHOTS ? resolve(process.env.PI_RM_SCREENSHOTS) : null;
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

await offlineCase("request monitor opens from UsagePopover and settings, jumps to busted request, and degrades gracefully on 404", async c => {
	c.reply = (_body, n) => {
		if (n === 1) return { text: "first reply", inputTokens: 8, cacheRead: 0, cacheWrite: 6000, outputTokens: 40 };
		if (n === 2) return { text: "second reply", inputTokens: 8, cacheRead: 6000, cacheWrite: 1200, outputTokens: 40 };
		return { text: "busted reply", inputTokens: 8, cacheRead: 1500, cacheWrite: 6500, outputTokens: 35 };
	};
	await c.start({ lang: "en" });
	const { page } = c.browser;
	const pageErrors = [];
	page.on("pageerror", err => pageErrors.push(err.message));

	await c.browser.submit("turn one");
	await page.getByText("first reply").waitFor();
	await c.browser.submit("turn two");
	await page.getByText("second reply").waitFor();
	await c.browser.submit("turn three");
	await page.getByText("busted reply").waitFor();

	// The fixture keeps the prefix byte-identical, so the CACHE_PREFIX_BUST is a provider-side warning.
	const alertDot = page.locator(".usage-alert-dot.is-warn");
	await alertDot.waitFor();
	assert.equal((await alertDot.textContent())?.trim(), "·", "alert dot includes non-color glyph");
	const triggerLabel = await page.locator(".usage-trigger").getAttribute("aria-label");
	assert.match(triggerLabel ?? "", /0 errors.*1 warning/i, "usage trigger aria-label announces request alerts");

	// Entry 1: Open via UsagePopover
	await page.locator(".usage-trigger").click();
	await page.locator(".usage-monitor-btn").click();
	const panel = page.locator(".rm-panel");
	await panel.waitFor();
	await panel.locator('[data-alert-code="CACHE_PREFIX_BUST"]').waitFor();

	// Inline clear confirmation: Escape and Cancel both keep telemetry intact
	await panel.locator(".rm-clear-btn").click();
	const confirmDialog = panel.locator('[role="alertdialog"]');
	await confirmDialog.waitFor();
	await page.keyboard.press("Escape");
	await confirmDialog.waitFor({ state: "hidden" });
	await panel.waitFor();
	await panel.locator(".rm-clear-btn").click();
	await confirmDialog.waitFor();
	await confirmDialog.locator(".rm-btn-neutral").click();
	await confirmDialog.waitFor({ state: "hidden" });
	assert.equal(await panel.locator(".rm-row").count(), 3, "cancelling clear keeps telemetry rows");

	// Jump to #3 via alert seq pill & inspect 4 detail tabs
	await panel.locator('.rm-mode-pill[data-mode="hybrid"]').waitFor();
	await panel.locator('[data-alert-code="CACHE_PREFIX_BUST"] .rm-seq-pill').first().click();
	await panel.locator('.rm-row.selected[data-request-seq="3"]').waitFor();
	await panel.locator(".rm-detail").waitFor();
	await panel.locator('.rm-detail-tab[data-detail-tab="structure"]').click();
	await panel.locator(".rm-skeleton-list").waitFor();
	await panel.locator('.rm-detail-tab[data-detail-tab="tools"]').click();
	await panel.locator(".rm-tools-list").waitFor();
	await panel.locator('.rm-detail-tab[data-detail-tab="overview"]').click();

	// Toggle built-in metrics guide
	await panel.locator('button[aria-label="Metrics & Troubleshooting Guide"]').click();
	await panel.locator(".rm-guide").waitFor();

	if (screenshotDir) {
		await page.setViewportSize({ width: 1480, height: 900 });
		await page.screenshot({ path: resolve(screenshotDir, "wide-light.png") });
		await page.evaluate(() => {
			document.documentElement.setAttribute("data-theme", "graphite");
			document.documentElement.setAttribute("data-appearance", "dark");
		});
		await page.screenshot({ path: resolve(screenshotDir, "wide-dark.png") });
		await page.setViewportSize({ width: 390, height: 844 });
		await page.screenshot({ path: resolve(screenshotDir, "narrow-dark.png") });
		await page.evaluate(() => {
			document.documentElement.removeAttribute("data-theme");
			document.documentElement.removeAttribute("data-appearance");
		});
		await page.setViewportSize({ width: 1480, height: 900 });
	}

	// Close drawer and reopen via Entry 2: TopBar Settings quick-actions menu
	await panel.locator(".tool-panel-hide").click();
	await panel.waitFor({ state: "hidden" });
	await page.locator(".nav-settings").click();
	await page.locator('[data-action="requests"]').click();
	await panel.waitFor();

	// Close drawer and test workbench slash commands: /requests and /trace-export
	await panel.locator(".tool-panel-hide").click();
	await panel.waitFor({ state: "hidden" });
	const input = page.locator(".inputbar textarea");
	await input.fill("/requests");
	await input.press("Enter");
	await panel.waitFor();
	// Running /requests again keeps the drawer open (idempotent)
	await input.fill("/requests");
	await input.press("Enter");
	await panel.waitFor();

	const [download] = await Promise.all([
		page.waitForEvent("download"),
		(async () => {
			await input.fill("/trace-export");
			await input.press("Enter");
		})(),
	]);
	const bundle = JSON.parse(readFileSync(await download.path(), "utf8"));
	assert.equal(bundle.schemaVersion, 1);
	assert.equal(bundle.records.length, 3);
	assert.equal(bundle.summary.cacheBustCount, 1);
	assert.equal(bundle.records.every(r => r.systemPreview === undefined), true, "trace-export strips systemPreview");

	// Graceful 404 degradation: intercept /api/requests -> 404 and refresh
	await page.route("**/api/requests*", route => route.fulfill({ status: 404, body: "Not Found" }));
	await panel.locator('button[aria-label="Refresh monitor"]').click();
	await panel.getByText("Request Monitor API is unavailable on this server.").waitFor();
	assert.deepEqual(pageErrors, [], "no uncaught page errors during 404 degradation");
}, { browser: true });
