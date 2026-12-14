import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("sound-settings", async c => {
	await c.start({ lang: "zh" });
	const { page } = c.browser;
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	const open = async () => {
		await page.locator(".topbar-more .chip").click();
		await page.locator(".sound-menu-summary").click();
		await page.locator(".sound-master").waitFor();
	};
	await open();
	const menu = page.locator(".sound-menu");
	assert.equal(await menu.locator(".sound-row").count(), 5);
	for (const name of ["问卷弹出", "回复结束", "回复开始", "出错"]) assert((await menu.innerText()).includes(name));
	const master = menu.locator(".sound-master input");
	const start = menu.locator(".sound-row", { hasText: "回复开始" });
	const toggle = start.locator('input[type="checkbox"]');
	const volume = menu.locator(".sound-volume input[type=range]");
	assert.equal(await toggle.isChecked(), false);
	assert.equal(await volume.inputValue(), "100");
	await master.uncheck();
	assert(await toggle.isDisabled());
	assert(await start.locator(".sound-preview").isDisabled());
	await master.check();
	await toggle.check();
	await volume.fill("30");
	assert.match(await menu.locator(".sound-vol-num").innerText(), /30/);
	await start.locator(".sound-preview").click();
	await page.reload();
	await open();
	assert(await toggle.isChecked());
	assert.equal(await volume.inputValue(), "30");
	assert.deepEqual(errors, []);
	c.evidence.push("four sound events, master gating, preview and persisted volume");
}, { browser: true, noRequests: true });
