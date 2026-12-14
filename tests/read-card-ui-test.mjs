import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { captureClipboard, openTool } from "./lib/chat-actions.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser([["web", 1440, "zh"], ["web", 375, "en", "graphite"]], async ({ page, snapshot, width }) => {
	const clipboard = await captureClipboard(page);
	const show = async (id, path, text, extra = {}) => {
		snapshot({ messages: [
			{ id: "u", role: "user", content: [{ type: "text", text: "Read " + id }] },
			{ id: "read-" + id, role: "assistant", content: [{ type: "toolCall", id, name: "read", argumentsText: JSON.stringify({ path }) }] },
			{ id: "r-" + id, role: "toolResult", toolName: "read", toolCallId: id, content: [{ type: "text", text }], durationMs: 120, ...extra },
		] });
		const row = await openTool(page, id);
		assert.equal(await page.locator(".execution-summary").count(), 0, "a lone read needs no outer disclosure");
		assert.equal(await row.locator(".execution-verb").textContent(), "Analyzed");
		assert.equal(await row.locator(".chat-file-mark").count(), 1);
		assert.equal(await row.locator(".execution-time,.execution-status").count(), 0, "a quick read is quiet");
		assert.equal(await row.locator(".execution-details").count(), 1);
		assert.equal(await row.locator(".execution-details").evaluate(el => getComputedStyle(el).borderTopWidth), "1px");
		assert(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
		return row;
	};
	const png = readFileSync("build/icon.png");
	const image = await show("img", "scratch/preview.png", "", {
		toolOutputUrl: "/api/tool-output?toolCallId=img",
		content: [
			{ type: "text", text: "Read image file [image/jpeg]\n[Image: original 3136x240, displayed at 2000x153. Multiply coordinates by 1.57 to map to original image.]" },
			{ type: "image", dataUrl: "data:image/png;base64," + png.toString("base64") },
		],
	});
	const img = image.locator(".execution-image img");
	await img.waitFor();
	await img.evaluate(el => el.decode());
	assert.equal(await image.locator(".execution-path").getAttribute("title"), "scratch/preview.png");
	assert.equal(await image.locator(".execution-output pre,.execution-code,.execution-controls a,.execution-controls .copy-btn").count(), 0);
	assert.doesNotMatch(await image.innerText(), /Multiply coordinates/);
	assert.equal(await image.locator(".execution-image a[download]").count(), 1);
	const download = page.waitForEvent("download");
	await image.locator(".execution-image a[download]").click();
	const file = await download;
	assert.equal(file.suggestedFilename(), "preview.png");
	assert.deepEqual(readFileSync(await file.path()), png);
	for (const appearance of ["dark", "light"]) {
		await page.evaluate(mode => document.documentElement.dataset.appearance = mode, appearance);
		assert(await img.evaluate(el => el.clientWidth <= el.parentElement.parentElement.clientWidth + 1));
	}
	await image.locator(".execution-disclosure").click();
	assert.equal(await image.locator(".execution-details").count(), 0);
	const collapsed = await image.evaluate(el => {
		const style = getComputedStyle(el);
		return { border: style.borderTopWidth, radius: style.borderTopLeftRadius, height: el.getBoundingClientRect().height };
	});
	assert.equal(collapsed.border, "0px");
	assert.equal(collapsed.radius, "0px");
	assert(collapsed.height <= 40, "a collapsed read stays on one line");
	await image.locator(".execution-disclosure").press("Enter");
	await img.waitFor();

	const source = Array.from({ length: 180 }, (_, i) => "\t\t\tconst line" + (i + 1) + " = " + (i + 1) + ";").join("\n");
	const code = await show("code", "src/app.ts:41-220", source);
	assert.equal(await code.locator(".execution-line").textContent(), "#L41-220");
	assert.equal(await code.locator(".execution-code .copy-btn").count(), 0);
	assert.equal(await code.locator(".execution-controls .copy-btn").count(), 1);
	assert.deepEqual(await code.locator(".execution-controls > button").evaluateAll(items => items.map(el => el.className)), ["execution-wrap", "copy-btn", "", "execution-zoom"]);
	await code.locator(".execution-controls .copy-btn").click();
	assert.equal(await clipboard(), source, "copy preserves tabs and the unabridged source");
	const lines = code.locator(".read-code-line");
	assert.equal(await lines.count(), 12);
	assert.equal(await lines.first().locator(".read-code-num").innerText(), "41");
	assert.equal(await lines.first().locator("code").textContent(), "const line1 = 1;");
	assert(await lines.first().locator(".hljs-keyword").count());
	await code.locator(".execution-more").click();
	assert.equal(await lines.count(), 180);
	assert.equal(await lines.last().locator(".read-code-num").innerText(), "220");
	assert.deepEqual(await lines.first().locator("code").evaluate(el => {
		const style = getComputedStyle(el);
		return [style.tabSize, style.fontVariantLigatures, style.whiteSpace];
	}), ["4", "none", "pre-wrap"]);
	await code.locator(".execution-more").click();
	await code.locator(".execution-zoom").click();
	const dialog = page.getByRole("dialog");
	await dialog.waitFor();
	assert.equal(await dialog.locator(".execution-details").evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
	assert.equal(await dialog.locator(".execution-controls .copy-btn").count(), 1);
	assert.equal(await dialog.locator(".read-code-line").count(), 180);
	await page.keyboard.press("Escape");
	await page.locator("dialog.execution-reader").waitFor({ state: "detached" });
	assert(await code.locator(".execution-zoom").evaluate(el => document.activeElement === el));
	assert.equal(await lines.count(), 12, "return from reader preserves the preview");

	const nested = await show("indent", "nested.ts", "\tif (isVisible) {\n\t\tconst value = '" + "word".repeat(150) + "';\n\t}");
	const continuation = nested.locator(".read-code-line code").nth(1);
	const whitespace = () => continuation.evaluate(el => {
		const style = getComputedStyle(el);
		return { padding: parseFloat(style.paddingLeft), indent: parseFloat(style.textIndent), wrap: style.whiteSpace, tab: style.tabSize };
	});
	const hanging = await whitespace();
	assert(hanging.padding > 0 && Math.abs(hanging.padding + hanging.indent) < 0.5, JSON.stringify(hanging));
	assert.equal(hanging.tab, "4");
	assert(await nested.locator(".execution-code").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await nested.locator(".execution-wrap").click();
	assert.deepEqual(await whitespace(), { padding: 0, indent: 0, wrap: "pre", tab: "4" });
	assert(await nested.locator(".execution-code").evaluate(el => el.scrollWidth > el.clientWidth));
	await nested.locator(".execution-wrap").click();
	assert.deepEqual(await whitespace(), hanging);

	const longName = "very-long-unbroken-segment-".repeat(12) + "final.ts";
	const long = await show("long", "src/" + longName, "const value = 1;\n");
	const title = long.locator(".chat-file-name > span");
	assert.equal(await title.textContent(), longName);
	assert.deepEqual(await title.evaluate(el => {
		const s = getComputedStyle(el);
		return [el.scrollWidth > el.clientWidth, s.overflow, s.textOverflow, s.whiteSpace];
	}), [true, "hidden", "ellipsis", "nowrap"], "long filename at " + width);
	assert(await long.locator(".execution-controls").evaluate(el => el.scrollWidth <= el.clientWidth + 1));

	const markdown = await show("doc", "README.md", "---\ntitle: Test\n---\n# Resume approval\n\nVerify the **reply**.");
	const body = markdown.locator(".execution-markdown");
	assert.equal(await body.locator("h1").textContent(), "Resume approval");
	assert.equal(await body.locator("dt").textContent(), "title");
	assert.equal(await body.locator("strong").textContent(), "reply");
	assert.deepEqual(await body.evaluate(el => {
		const style = getComputedStyle(el);
		return [style.borderTopWidth, style.borderRadius, style.backgroundColor];
	}), ["0px", "0px", "rgba(0, 0, 0, 0)"]);
	assert.equal(await markdown.locator(".execution-source,.execution-zoom,.execution-controls .copy-btn").count(), 3);
	const colors = new Set();
	for (const appearance of ["light", "dark"]) {
		await page.evaluate(mode => document.documentElement.dataset.appearance = mode, appearance);
		const header = markdown.locator(".execution-controls");
		await header.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		colors.add(await header.evaluate(el => getComputedStyle(el).backgroundColor));
		assert(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	}
	assert.equal(colors.size, 2, "the header follows appearance");
	await markdown.locator(".execution-source").click();
	assert.match(await markdown.locator(".execution-output").innerText(), /# Resume approval/);
	assert.equal(await markdown.locator(".execution-output code").first().evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
	await markdown.locator(".execution-source").click();
	await body.locator("h1").waitFor();
});
console.log("PASS flat read rows, images, source, indentation, wrapping, line numbers, Markdown, clipboard, zoom and themes");
