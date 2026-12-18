import assert from "node:assert/strict";
import { terminalTurn } from "./lib/pi-terminal.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";

for (const [lang, width, theme] of [["en", 1480, "warm"], ["zh", 390, "graphite"]]) {
	await offlineCase("official terminal opens, forwards input and restores Web on " + width, async c => {
		const settings = { lastChangelogVersion: "1.10.0", quietStartup: true, defaultThinkingLevel: "off" };
		const wire = await c.start({ lang, theme, settings }), { page } = c.browser;
		c.reply = () => "terminal browser proof";
		await page.setViewportSize({ width, height: 870 });
		await terminalTurn({ wire, page, width, lang, input: "hello from terminal", reply: "terminal browser proof", evidence: "tui-" + width });
		assert.match(JSON.stringify(c.requests[0].messages), /hello from terminal/);
		assert.equal(c.requests.length, 1);
	}, { browser: true });
}
