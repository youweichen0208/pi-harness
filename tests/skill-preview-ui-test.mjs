import assert from "node:assert/strict";
import { captureClipboard, openTool } from "./lib/chat-actions.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser([["web", 375, "zh"], ["darwin", 1080, "en", "graphite"]], async ({ page, snapshot }) => {
	const clipboard = await captureClipboard(page);
	const path = "/Applications/pi.app/Contents/Resources/app/assets/skills/engineering/SKILL.md";
	const source = "---\nname: engineering\ndescription: Test\n---\n# Engineering\n\n" + "Wrapped paragraph. ".repeat(160) + "End of document.";
	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "Check skills" }] }];
	for (const [id, text] of [["long", source], ["short", "# Short"]]) {
		messages.push({ id: id + "-intro", role: "assistant", content: [{ type: "text", text: "Next skill " + id }] },
			{ id: id + "-call", role: "assistant", content: [{ type: "toolCall", id, name: "read", argumentsText: JSON.stringify({ path }), skill: { name: "engineering", path } }] },
			{ id: id + "-result", role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text }] });
	}
	snapshot({ messages });
	const row = await openTool(page, "long");
	assert.equal(await row.locator(".execution-verb").textContent(), "Used skill");
	assert.equal(await row.locator(".execution-subject").textContent(), "engineering");
	assert.equal(await row.locator(".execution-controls").count(), 1);
	const card = row.locator(".skill-preview");
	const metadata = card.locator("details");
	assert.equal(await metadata.evaluate(el => el.open), false);
	await metadata.locator("summary").press("Enter");
	assert.equal(await metadata.locator("dt").count(), 2);
	const crumb = card.locator(".skill-preview-path button");
	assert.equal(await crumb.textContent(), "skills / engineering");
	await crumb.click();
	assert.equal(await clipboard(), path);
	const clip = card.locator(".skill-preview-clip");
	assert.equal(await clip.evaluate(el => el.clientHeight), 180);
	assert.equal(await clip.locator("h1").evaluate(el => getComputedStyle(el).fontSize), "20px");
	assert.equal(await clip.locator("p").evaluate(el => getComputedStyle(el).lineHeight), "23px");
	await card.locator(".execution-more").click();
	assert(await clip.evaluate(el => el.clientHeight > 180));
	await card.locator(".execution-more").click();
	await row.locator(".execution-source").click();
	assert.equal(await clip.locator("pre").textContent(), source);
	await row.locator(".execution-controls .copy-btn").click();
	assert.equal(await clipboard(), source);
	await row.locator(".execution-zoom").click();
	const reader = page.getByRole("dialog");
	assert.equal(await reader.locator("pre").textContent(), source);
	assert(await reader.locator(".skill-preview-clip").evaluate(el => el.clientHeight > 180));
	await page.keyboard.press("Escape");
	await reader.waitFor({ state: "hidden" });
	const short = await openTool(page, "short");
	assert.equal(await short.locator(".skill-preview h1").textContent(), "Short");
	assert.equal(await short.locator(".execution-more").count(), 0);
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
});
console.log("PASS skill disclosure, metadata, clipboard, reader and narrow layout");
