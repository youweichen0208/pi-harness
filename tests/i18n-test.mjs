// Fresh browser storage should default to Chinese and persist an explicit choice.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("i18n", async c => {
	await c.start({ lang: "" });
	const { page } = c.browser;
	const chat = page.locator(".unified-nav [data-nav-id=chat]");
	const language = async name => {
		await page.locator(".topbar-more .chip").click();
		await page.locator(".workspace-settings-menu").getByRole("button", { name, exact: true }).click();
	};
	await page.getByRole("button", { name: "设置", exact: true }).first().waitFor();
	assert.equal(await chat.getAttribute("aria-label"), "对话");
	await language("English");
	await page.locator('.unified-nav [data-nav-id=chat][aria-label="Chat"]').waitFor();
	assert.equal(await page.evaluate(() => localStorage.getItem("pi-harness:lang")), "en");
	await page.locator(".chip-model:visible").first().click();
	await page.locator(".dd-menu-model .dd-header").filter({ hasText: "Available models" }).waitFor();
	await page.keyboard.press("Escape");
	await page.reload();
	await page.locator(".inputbar textarea").waitFor();
	assert.equal(await chat.getAttribute("aria-label"), "Chat");
	await language("中文");
	await page.locator('.unified-nav [data-nav-id=chat][aria-label="对话"]').waitFor();
	assert.equal(await page.evaluate(() => localStorage.getItem("pi-harness:lang")), "zh");
	c.evidence.push("Chinese default, translated model picker, English reload, switch back");
}, { browser: true, noRequests: true });
