import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

// History now uses LazyMount. Scrolling through the window must restore
// full answers and preserve the same message anchors on both layouts.
await withSnapshotBrowser([["web", 1280, "zh"], ["web", 390, "en"]], async ({ page, snapshot, width }) => {
	const messages = Array.from({ length: 50 }, (_, index) => ({
		id: "history-" + index, role: index % 2 ? "assistant" : "user", timestamp: Date.now() + index,
		content: [{ type: "text", text: index + " " + "Long exchange. ".repeat(18) + "end-" + index }],
	}));
	snapshot({ messages });
	const list = page.locator(".messages");
	const row = i => page.locator('.msg-assistant[data-msg-id="history-' + i + '"]');
	await row(49).waitFor();
	const input = page.locator(".inputbar textarea");
	await input.fill("Keep this draft");
	for (const index of [1, 49, 1]) {
		await page.waitForFunction(bottom => {
			const el = document.querySelector(".messages");
			el.dispatchEvent(new WheelEvent("wheel", { deltaY: bottom ? 1000 : -1000, bubbles: true }));
			el.scrollTop = bottom ? el.scrollHeight : 0;
			const row = el.querySelector(bottom ? '[data-msg-id="history-49"].msg-assistant' : '[data-msg-id="history-1"].msg-assistant');
			if (!row) return false;
			const rect = row.getBoundingClientRect();
			return rect.top < el.getBoundingClientRect().bottom && rect.bottom > el.getBoundingClientRect().top;
		}, index === 49, { polling: 100 });
		await row(index).getByText(messages[index].content[0].text, { exact: true }).waitFor();
		assert.equal(await row(index).count(), 1);
		assert.equal(await list.locator(".msg-collapsed").count(), 0);
		assert(await row(index).evaluate(el => el.scrollWidth <= el.clientWidth + 1), "No row overflow at " + width);
	}
	assert.equal(await input.inputValue(), "Keep this draft");
});
console.log("PASS full transcript remount, anchors, draft continuity and narrow layout");
