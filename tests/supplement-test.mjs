import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";
import { textOf } from "./lib/pi-workbench.mjs";

await offlineCase("supplement", async c => {
	const gate = Promise.withResolvers();
	const question = "First request", extra = "Separate follow-up";
	c.reply = async (_, n) => n === 1 ? gate.promise : n === 2 ? "Second answer" : undefined;
	const wire = await c.start();
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	try {
		await c.browser.submit(question);
		await wire.wait(() => wire.state.isStreaming && c.requests.length === 1, "busy first turn");
		await page.locator(".composer-action.stop").waitFor();
		await c.browser.waitForComposer("");
		await input.fill(extra);
		await input.press("Alt+Enter");
		await wire.wait(() => wire.state.queue.followUp.includes(extra), "queued follow-up");
		await c.browser.waitForComposer("");
		assert.equal(await input.inputValue(), "");
		assert.equal(wire.sent.find(m => m.type === "prompt" && m.text === extra)?.queue, true);
		assert.equal(c.requests.length, 1);
	} finally { gate.resolve("First answer"); }
	await wire.wait(() => !wire.state.isStreaming && wire.activity.events.some(e => e.name === "agent_settled") &&
		textOf(wire.messages.at(-1)) === "Second answer", "automatic follow-up completion");
	assert.deepEqual(wire.messages.filter(m => m.role === "user" || m.role === "assistant").map(textOf),
		[question, "First answer", extra, "Second answer"]);
	assert.equal(c.requests.length, 2);
	assert.equal(wire.state.queue.followUp.length, 0);
	await page.locator(".msg-assistant .msg-text").filter({ hasText: "Second answer" }).waitFor();
	c.evidence.push("Alt+Enter queued during a held request, then delivered and answered once");
}, { browser: true });
