// Exercise protected /new, the actual new-chat shortcut and blank chat reuse.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("session-draft", async c => {
	c.reply = () => "First answer";
	const wire = await c.start();
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	const firstId = wire.id;
	const send = () => wire.sent.filter(m => m.type === "prompt").at(-1);
	const outcome = id => wire.events.find(e => e.type === "prompt_result" && e.requestId === id && e.receipt !== "processing");
	await wire.turn("First question", { browser: c.browser });
	const request = send();
	assert(outcome(request.requestId)?.ok);
	const denied = await c.browser.submit("/new");
	const rejected = await wire.wait(() => outcome(denied.requestId), "session guard");
	assert.equal(rejected.receipt, "rejected");
	assert.equal(await input.inputValue(), "/new");
	assert.equal(wire.id, firstId);
	await input.fill("Draft for the first conversation");
	await page.keyboard.press(process.platform === "darwin" ? "Meta+n" : "Control+n");
	await wire.wait(() => wire.id !== firstId && wire.state.omp?.ready, "new chat binding");
	const nextId = wire.id;
	await page.waitForFunction(() => document.querySelector(".inputbar textarea")?.value === "");
	await input.fill("Draft for the second conversation");
	// The new chat action reuses an existing empty chat.
	const after = wire.events.length;
	const sent = wire.sent.length;
	await page.keyboard.press(process.platform === "darwin" ? "Meta+n" : "Control+n");
	await wire.wait(() => wire.sent.slice(sent).some(m => m.type === "new_chat") &&
		wire.events.slice(after).some(m => m.type === "snapshot" && m.state.omp?.ready), "blank chat reuse");
	assert.equal(wire.id, nextId);
	assert.equal(await input.inputValue(), "Draft for the second conversation");
	assert.equal(c.requests.length, 1);
	c.evidence.push("rejected /new retained input, workspace shortcut isolated drafts, reusable blank preserved");
}, { browser: true });
