import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";

for (const [theme, width] of [["warm", 1480], ["graphite", 420]]) {
	await offlineCase("native chat without workflow controls at " + width, async c => {
		c.reply = () => "Native Pi ready";
		const wire = await c.start({ theme });
		const { page } = c.browser;
		await page.setViewportSize({ width, height: 900 });
		assert.equal(await wire.turn("Hello Pi", { browser: c.browser }), "Native Pi ready");
		await c.browser.answerVisible("Native Pi ready");
		assert.equal(await page.locator(".pi-mode, .pi-plan-card, .pi-ask-card, .activity-panel, .workspace-tasks").count(), 0);
		assert(await page.locator(".inputbar textarea").isVisible());
		assert.equal(await page.locator("html").getAttribute("data-appearance"), theme === "graphite" ? "dark" : "light");
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (process.env.PI_NATIVE_SCREENSHOTS) await page.screenshot({ path: process.env.PI_NATIVE_SCREENSHOTS + "/" + theme + ".png" });
	}, { browser: true });
}
