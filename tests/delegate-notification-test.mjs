import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

const notification = "[acp_delegate FAILED ⚠️] **researcher** (runId `del_mvqe9kh7_2098`, exit ?) No delegates are currently running. This delegate did NOT complete its task — its result is missing from your work. Read the error excerpt (and the result file if present), then decide whether to re-dispatch the task before wrapping up. This is an automated system notification, NOT a user message.\n\nError excerpt: fixture process exited unexpectedly.";

await offlineCase("delegate-notification", async c => {
	await mkdir(join(c.profile, "extensions"));
	await writeFile(join(c.profile, "extensions", "notify.ts"), `export default pi => pi.registerCommand("fixture-notice", {
		handler: async () => { pi.sendUserMessage(${JSON.stringify(notification)}); }
	});`);
	c.reply = () => "Notice received";
	const wire = await c.start();
	if (c.browser) await c.browser.submit("/fixture-notice send");
	else await wire.submit("/fixture-notice");
	await wire.wait(() => wire.messages.some(m => m.customType === "acp-delegate") &&
		!wire.state.isStreaming && wire.activity.events.some(e => e.name === "session_settled") &&
		wire.messages.some(m => m.role === "assistant"), "notification and response");
	const projected = wire.messages.find(m => m.customType === "acp-delegate");
	assert.equal(projected.role, "custom");
	assert.equal(projected.content[0].text, notification);
	assert.equal(c.requests.length, 1);
	assert(c.requests[0].messages.some(m => m.role === "user" && m.content.some(b => b.text?.includes(notification))));
	c.evidence.push("extension message preserved for model and displayed as a notification");
	if (c.browser) {
		const { page } = c.browser;
		const notice = page.locator(".delegate-notification");
		await notice.waitFor();
		assert.equal(await notice.getAttribute("open"), null);
		assert.match(await notice.locator("summary").innerText(), /researcher/);
		assert.equal(await notice.locator("pre").isVisible(), false);
		await notice.locator("summary").click();
		assert.equal(await notice.locator("pre").innerText(), notification);
		await page.setViewportSize({ width: 390, height: 800 });
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
		await page.reload(); await notice.waitFor();
		await notice.locator("summary").focus(); await page.keyboard.press("Enter");
		assert.equal(await notice.locator("pre").isVisible(), true);
		await page.keyboard.press("Enter");
		assert.equal(await notice.getAttribute("open"), null);
		c.evidence.push("keyboard disclosure, narrow layout, reload");
	}
}, { browser: process.argv.includes("--browser") });
