import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
	const longPath = "/projects/" + "long-directory/".repeat(40);
	const markdown = ["中文与 **English** 混排，检查 `--chat-activity-fg`。", "长路径 `" + longPath + "`。", "1. First\n2. Second", "| 顺序 | Ratio | Path |\n| --- | --- | --- |\n| 1 | 4.5 : 1 | " + longPath + " |", "```js\nconst x = 1;\n```"].join("\n\n");
	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "检查排版" }] },
		{ id: "a", role: "assistant", content: [{ type: "text", text: markdown }] }];
	let base;
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		const upstream = route.connectToServer();
		route.onMessage(w => upstream.send(w));
		upstream.onMessage(w => {
			const m = JSON.parse(String(w));
			if (m.type !== "snapshot" && m.type !== "snapshot_delta") return route.send(w);
			base = { ...base, ...m.state };
			route.send(JSON.stringify({ type: "snapshot", state: { ...base, piConfigured: true, messages, streamingMessage: null } }));
		});
	});
	await page.goto(fixture.base + "/?token=" + fixture.token);
	const prose = page.locator(".normal-chat-tools .msg-assistant .msg-text > .md");
	await prose.waitFor();
	const table = prose.locator(".reply-table");
	assert.equal(await table.locator("td[data-numeric]").last().evaluate(el => getComputedStyle(el).textAlign), "right");
	assert(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert.equal(await table.locator("td").first().evaluate(el => getComputedStyle(el).textAlign), "center");
	assert.deepEqual(await table.locator("td").first().evaluate(el => [getComputedStyle(el).lineHeight, getComputedStyle(el).padding]), ["24px", "8px 12px"]);
	assert.equal(await prose.locator("ol").evaluate(el => getComputedStyle(el).paddingInlineStart), "24px");
	const code = prose.locator(".reply-codeblock");
	assert.equal(await code.locator(".codeblock-bar").evaluate(el => el.offsetHeight), 36);
	await code.locator(".reply-wrap").click();
	assert.equal(await code.locator("pre code").evaluate(el => getComputedStyle(el).whiteSpace), "pre-wrap");
	for (const width of [1750, 375]) {
		await page.setViewportSize({ width, height: 900 });
		for (const scale of [1, 1.25, 1.5]) for (const theme of ["light", "dark"]) {
			await page.evaluate(({ scale, theme }) => {
				document.documentElement.style.zoom = scale;
				document.documentElement.dataset.appearance = theme;
			}, { scale, theme });
			const header = page.locator(".normal-chat-tools .msg-assistant > .msg-meta");
			assert.deepEqual(await header.evaluate(el => {
				const role = el.querySelector(".msg-role");
				const logo = getComputedStyle(role, "::before");
				const label = getComputedStyle(role);
				return [el.offsetHeight, getComputedStyle(el).marginBottom, getComputedStyle(el).alignItems,
					logo.width, logo.height, logo.backgroundColor, logo.borderTopWidth, logo.boxShadow,
					label.fontSize, label.fontWeight, label.columnGap];
			}), [28, "12px", "center", "22px", "22px", "rgba(0, 0, 0, 0)", "0px", "none", "14px", "600", "8px"]);
			const p = prose.locator("p").first();
			assert.deepEqual(await p.evaluate(el => {
				const s = getComputedStyle(el);
				return [s.fontSize, s.lineHeight, s.fontWeight, s.marginBottom];
			}), ["16px", "28px", "400", "14px"]);
			assert.equal(await p.locator("strong").evaluate(el => getComputedStyle(el).fontWeight), "600");
			const token = p.locator("code[data-short-token]");
			const columnWidth = await prose.evaluate(el => el.clientWidth);
			assert(columnWidth <= 840);
			assert.deepEqual(await token.evaluate(el => {
				const s = getComputedStyle(el);
				return [s.display, s.fontSize, s.padding, s.borderRadius, s.backgroundColor];
			}), [columnWidth > 480 ? "inline-block" : "inline", "14px", "1px 4px", "4px", theme === "dark" ? "rgb(52, 54, 61)" : "rgb(236, 238, 241)"]);
			assert.equal(await prose.locator("pre code").getAttribute("data-short-token"), null);
			assert.equal(await prose.locator("p code").last().textContent(), longPath);
			const dimensions = await prose.evaluate(el => [el, ...el.querySelectorAll("p,code,pre,.codeblock")].map(x => [x.tagName, x.scrollWidth, x.clientWidth, getComputedStyle(x).display, getComputedStyle(x).whiteSpace]));
			assert(dimensions[0][1] <= dimensions[0][2] + 1, JSON.stringify({width,scale,dimensions}));
		}
	}
	console.log("PASS chat typography, token wrapping, themes and 100/125/150% zoom");
} finally {
	await browser?.close();
	await fixture.stop();
}
