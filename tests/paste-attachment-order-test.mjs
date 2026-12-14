import { profileEnv } from "./lib/omp-profile.mjs";
// Exercise the clipboard through the browser and inspect the local provider request.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-paste-order-"));
let harness, browser, received;
const model = createServer(async (req, res) => {
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[]}'); return; }
	let body = "";
	for await (const chunk of req) body += chunk;
	received = JSON.parse(body);
	res.writeHead(200, { "content-type": "text/event-stream" });
	res.end('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
try {
	await listenIsolated(model);

	const models = { providers: { fixture: {
		api: "openai-completions", apiKey: "fixture", baseUrl: `http://127.0.0.1:${model.address().port}`,
		models: [{ id: "vision", reasoning: false, input: ["text", "image"], contextWindow: 64000, maxTokens: 4096 }],
	} } };
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, ...profileEnv(join(root, "data"), { models }) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	await page.addInitScript(() => localStorage.setItem("pi-harness:lang", "en"));
	await page.goto(`http://127.0.0.1:${harness.port}`);
	const input = page.locator(".inputbox textarea:not(:disabled)");
	await input.fill("Before AFTER");
	await input.evaluate(async ta => {
		ta.setSelectionRange(7, 7);
		const data = new DataTransfer();
		for (const [i, color] of ["red", "blue", "lime"].entries()) {
			const canvas = document.createElement("canvas");
			const ctx = canvas.getContext("2d");
			ctx.fillStyle = color;
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			const png = await new Promise(resolve => canvas.toBlob(resolve));
			data.items.add(new File([png], "same.png", { type: "image/png" }));
			data.items.add(new File(["contents-" + i], "same.txt", { type: "text/plain" }));
		}
		ta.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
	});
	assert.equal(await input.inputValue(), "Before [Image #1] [File #1] [Image #2] [File #2] [Image #3] [File #3]AFTER");
	await page.locator(".attach-chip.image").nth(2).waitFor();
	await page.locator(".attach-chip.file").nth(2).waitFor();
	const firstImage = page.locator(".attach-chip").filter({ hasText: "Image #1" });
	await page.waitForFunction(() => [...document.querySelectorAll(".attach-thumbnail")].filter(img => img.naturalWidth > 0).length === 3);
	await firstImage.getByRole("button").click();
	assert(!(await input.inputValue()).includes("[Image #1]"));
	await input.fill("Compare [Image #3] with [Image #2], then read [File #2] before [File #1].");
	await input.press("Enter");
	for (let i = 0; i < 150 && !received; i++) await page.waitForTimeout(100);
	const parts = received?.messages.findLast(m => m.role === "user")?.content;
	const images = parts?.filter(p => p.type === "image_url") ?? [];
	assert.equal(images.length, 2);
	const pixels = await page.evaluate(async urls => Promise.all(urls.map(async url => {
		const bitmap = await createImageBitmap(await (await fetch(url)).blob());
		const ctx = document.createElement("canvas").getContext("2d");
		ctx.drawImage(bitmap, 0, 0);
		return [...ctx.getImageData(0, 0, 1, 1).data];
	})), images.map(p => p.image_url.url));
	// OMP may recompress PNGs. Compare channels with a small codec tolerance.
	for (const [index, expected] of [[0, 255, 0, 255], [0, 0, 255, 255]].entries()) {
		assert(expected.every((channel, i) => Math.abs(channel - pixels[index][i]) <= 4), JSON.stringify(pixels));
	}
	const text = parts.filter(p => p.type === "text").map(p => p.text).join("\n");
	assert.match(text, /Compare \[Image #3\] \(attached image 1\) with \[Image #2\], then read \[File #2\] before \[File #1\]/);
	assert.match(text, /\[File #1\] same\.txt[^\n]*\n`+\ncontents-0/);
	assert.match(text, /\[File #2\] same\.txt[^\n]*\n`+\ncontents-1/);
	console.log("PASS cursor insertion, mixed clipboard, removal, duplicate names and provider attachment mapping");
} finally {
	await browser?.close();
	await harness?.stop();
	model.closeAllConnections();
	model.close();
	rmSync(root, { recursive: true, force: true });
}
