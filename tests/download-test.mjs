import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("download", async c => {
	const name = "报告.zip", bytes = Buffer.from("PK\u0003\u0004\0zipcontent-测试内容");
	await writeFile(join(c.cwd, name), bytes);
	await c.start();
	const { page } = c.browser;
	await page.locator(".workspace-files-toggle").click();
	await page.locator(".file-name", { hasText: name }).click();
	const option = page.locator(".fp-more-actions").getByRole("button", { name: /Download/ });
	const menu = page.locator(".fp-more summary");
	// Capture the picker writer in memory. No OS dialog or external save.
	await page.evaluate(() => {
		window.showSaveFilePicker = async ({ suggestedName }) => ({
			createWritable: async () => ({
				async write(blob) { window.captured = { suggestedName, bytes: [...new Uint8Array(await blob.arrayBuffer())] }; },
				async close() { window.saved = true; },
			}),
		});
	});
	await menu.click();
	await option.click();
	await page.waitForFunction(() => window.saved);
	assert.deepEqual(await page.evaluate(() => window.captured), { suggestedName: name, bytes: [...bytes] });
	await page.evaluate(() => { window.showSaveFilePicker = undefined; });
	await menu.click();
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		option.click(),
	]);
	assert.equal(await download.failure(), null);
	assert.equal(download.suggestedFilename(), name);
	assert.deepEqual(await readFile(await download.path()), bytes);
	c.evidence.push("browser download preserved the Unicode filename and binary bytes");
}, { browser: true, noRequests: true });
