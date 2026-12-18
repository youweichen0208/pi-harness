import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("settings-browser", async c => {
	const wire = await c.start();
	const { page } = c.browser;
	await page.locator(".topbar-more .chip").click();
	await page.locator(".dd-menu").getByRole("button", { name: "All settings" }).click();
	const dialog = page.locator(".settings-modal");
	const tabs = dialog.locator(".settings-tab");
	assert.deepEqual(await tabs.allTextContents(), ["Pi", "System prompt", "Appearance"]);
	await tabs.first().click();
	assert.equal(await dialog.locator("dd code").first().textContent(), wire.state.runtime.profile);
	assert.deepEqual(await dialog.locator("li code").allTextContents(), wire.state.tools);
	for (const width of [1440, 390]) {
		await page.setViewportSize({ width, height: 880 });
		const reference = await dialog.boundingBox();
		for (const tab of await tabs.all()) {
			await tab.click();
			const box = await dialog.boundingBox();
			const close = await dialog.locator(".modal-head button").boundingBox();
			assert(box.x >= -1 && box.x + box.width <= width + 1 && close.x > box.x + box.width - 90);
			assert.equal(box.width, reference.width);
		}
	}
	await dialog.getByRole("button", { name: "System prompt", exact: true }).click();
	await wire.wait(() => wire.events.some(e => e.type === "settings_state" && e.settings.effectiveSystemPrompt), "runtime prompt");
	const settings = wire.events.findLast(e => e.type === "settings_state").settings;
	assert.equal(settings.runtimeId, wire.state.runtime.runtimeId);
	const prompt = settings.effectiveSystemPrompt;
	assert.equal(await dialog.locator("pre").textContent(), prompt);
	assert.equal(await dialog.locator("textarea, [contenteditable=true]").count(), 0);
	await page.keyboard.press("Escape");
	await dialog.waitFor({ state: "detached" });
	c.evidence.push("runtime tools, read-only prompt, desktop and narrow settings, Escape");
}, { browser: true, noRequests: true });
