import assert from "node:assert/strict";
import { contrastRatios } from "./lib/contrast.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser([["web", 375, "zh"]], async ({ page, snapshot }) => {
	const longPath = "/projects/" + "long-directory/".repeat(40);
	const markdown = ["中文与 **English** 混排，检查 `--chat-activity-fg`。", "长路径 `" + longPath + "`。", "1. First\n2. Second", "| 顺序 | Ratio | Path |\n| :---: | --- | --- |\n| 1 | 4.5 : 1 | " + longPath + " |", "```js\nconst x = 1;\n```"].join("\n\n");
	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "检查排版" }] },
		{ id: "a", role: "assistant", content: [{ type: "text", text: markdown }] }];
	snapshot({ messages });
	const prose = page.locator(".normal-chat-tools .msg-assistant .msg-text > .md");
	await prose.waitFor();
	const table = prose.locator(".reply-table");
	assert.equal(await table.locator("td[data-numeric]").last().evaluate(el => getComputedStyle(el).textAlign), "right");
	assert(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert.equal(await table.locator("td").first().evaluate(el => getComputedStyle(el).textAlign), "center");
	assert.deepEqual(await table.locator("td").first().evaluate(el => [getComputedStyle(el).lineHeight, getComputedStyle(el).padding]), ["20px", "9px 12px"]);
	assert.equal(await prose.locator("ol").evaluate(el => getComputedStyle(el).paddingInlineStart), "17.5px");
	const code = prose.locator(".reply-codeblock");
	assert.equal(await code.locator(".codeblock-bar").evaluate(el => el.offsetHeight), 34);
	await code.locator(".reply-wrap").click();
	assert.equal(await code.locator("pre code").evaluate(el => getComputedStyle(el).whiteSpace), "pre-wrap");
	for (const width of [1750, 375]) {
		await page.setViewportSize({ width, height: 900 });
		for (const scale of [1, 1.25, 1.5]) for (const theme of ["light", "dark"]) {
			await page.evaluate(({ scale, theme }) => {
				document.documentElement.style.zoom = scale;
				document.documentElement.dataset.appearance = theme;
			}, { scale, theme });
			assert.equal(await page.locator(".msg-assistant > .msg-meta, .msg-role").count(), 0);
			assert.equal(await page.locator(".msg-assistant").evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
			const p = prose.locator("p").first();
			assert.deepEqual(await p.evaluate(el => {
				const s = getComputedStyle(el);
				return [s.fontSize, s.lineHeight, s.fontWeight, s.marginBottom];
			}), ["14px", "22px", "400", "12px"]);
			assert.equal(await p.locator("strong").evaluate(el => getComputedStyle(el).fontWeight), "600");
			const token = p.locator("code[data-short-token]");
			const columnWidth = await prose.evaluate(el => el.clientWidth);
			assert(columnWidth <= 840);
			const surface = await token.evaluate(el => {
				const sample = document.createElement("span");
				sample.style.backgroundColor = "var(--workspace-well)";
				el.after(sample);
				const color = getComputedStyle(sample).backgroundColor;
				sample.remove();
				return color;
			});
			assert.notEqual(surface, "rgba(0, 0, 0, 0)");
			const [contrast] = await contrastRatios(page, ".normal-chat-tools .msg-text code[data-short-token]");
			assert(contrast.ratio >= 4.5, JSON.stringify(contrast));
			assert.deepEqual(await token.evaluate(el => {
				const s = getComputedStyle(el);
				return [s.display, s.fontSize, s.padding, s.borderRadius, s.backgroundColor];
			}), [columnWidth > 480 ? "inline-block" : "inline", "12.5px", "1px 4px", "6px", surface]);
			assert.equal(await prose.locator("pre code").getAttribute("data-short-token"), null);
			assert.equal(await prose.locator("p code").last().textContent(), longPath);
			const dimensions = await prose.evaluate(el => [el, ...el.querySelectorAll("p,code,pre,.codeblock")].map(x => [x.tagName, x.scrollWidth, x.clientWidth, getComputedStyle(x).display, getComputedStyle(x).whiteSpace]));
			assert(dimensions[0][1] <= dimensions[0][2] + 1, JSON.stringify({width,scale,dimensions}));
		}
	}
});
console.log("PASS chat typography, token wrapping, table layout, themes and 100/125/150% zoom");
