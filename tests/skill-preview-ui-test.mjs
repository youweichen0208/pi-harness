import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 375, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });
	const path = "/Applications/pi.app/Contents/Resources/app/assets/skills/engineering/SKILL.md";
	const source = "---\nname: engineering\ndescription: Test\n---\n# Engineering\n\n" + "Wrapped paragraph. ".repeat(160) + "End of document.";
	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "Check skills" }] }];
	for (const [id, text] of [["long", source], ["short", "# Short"]]) {
		messages.push({ id: id + "-call", role: "assistant", content: [{ type: "toolCall", id, name: "read", argumentsText: JSON.stringify({ path }), skill: { name: "engineering", path } }] },
			{ id: id + "-result", role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text }] });
	}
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
	const rows = page.locator(".toolcall-skill");
	await rows.first().locator(".toolcall-read-head").click();
	const card = rows.first().locator(".skill-preview").first();
	const metadata = card.locator("details");
	assert.equal(await metadata.evaluate(el => el.open), false);
	await metadata.locator("summary").press("Enter");
	assert.equal(await metadata.locator("dt").count(), 2);
	const crumb = card.locator(".skill-preview-path button");
	assert.equal(await crumb.textContent(), "skills / engineering");
	await crumb.click();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), path);
	const clip = card.locator(".skill-preview-clip");
	assert.equal(await clip.evaluate(el => el.clientHeight), 180);
	assert.equal(await clip.locator("h1").evaluate(el => getComputedStyle(el).fontSize), "20px");
	assert.equal(await clip.locator("p").evaluate(el => getComputedStyle(el).lineHeight), "23px");
	await card.locator(".tool-card-footer").click();
	assert(await clip.evaluate(el => el.clientHeight > 180));
	await card.locator(".tool-card-footer").click();
	await card.locator("[aria-pressed]").click();
	assert.equal(await clip.locator("pre").textContent(), source);
	await card.locator(".tool-card-actions .copy-btn").click();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source);
	await card.locator(".tool-card-actions button").last().click();
	const reader = page.getByRole("dialog");
	assert.equal(await reader.locator("pre").textContent(), source);
	assert(await reader.locator(".skill-preview-clip").evaluate(el => el.clientHeight > 180));
	await page.keyboard.press("Escape");
	await reader.waitFor({ state: "hidden" });
	await rows.last().locator(".toolcall-read-head").click();
	assert.equal(await rows.last().locator(".skill-preview h1").textContent(), "Short");
	assert.equal(await rows.last().locator(".tool-card-footer").count(), 0);
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	console.log("PASS skill preview, measured disclosure, metadata, clipboard, reader and narrow layout");
} finally {
	await browser?.close();
	await fixture.stop();
}
