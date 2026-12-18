// Exercise rejected drafts, the workbench /new command and blank chat reuse.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("session-draft", async c => {
	c.reply = () => "First answer";
	const wire = await c.start();
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	const welcome = page.locator(".empty-state .welcome-motto");
	await welcome.waitFor();
	const firstId = wire.id;
	const send = () => wire.sent.filter(m => m.type === "prompt").at(-1);
	const outcome = id => wire.events.find(e => e.type === "prompt_result" && e.requestId === id && e.receipt !== "processing");
	await wire.turn("First question", { browser: c.browser });
	const request = send();
	assert(outcome(request.requestId)?.ok);
	await welcome.waitFor({ state: "detached" });
	const denied = await c.browser.submit("/export invalid");
	const rejected = await wire.wait(() => outcome(denied.requestId), "invalid export");
	assert.equal(rejected.receipt, "rejected");
	await c.browser.waitForComposer(denied.text);
	assert.equal(await input.inputValue(), "/export invalid");
	assert.equal(wire.id, firstId);
	const newChat = () => page.keyboard.press(process.platform === "darwin" ? "Meta+n" : "Control+n");
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.evaluate(() => {
		window.welcomeStarts = 0;
		document.addEventListener("animationstart", event => {
			if (event.animationName === "welcome-fall" && event.target.matches(".welcome-base")) window.welcomeStarts++;
		});
	});
	await input.fill("Draft for the first conversation");
	await newChat();
	await wire.wait(() => wire.id !== firstId && wire.state.runtime?.ready, "new chat binding");
	await welcome.waitFor();
	await page.waitForFunction(() => window.welcomeStarts === 1);
	const nextId = wire.id;
	await page.waitForFunction(() => document.querySelector(".inputbar textarea")?.value === "");
	// Both /new and the shortcut reuse an existing empty chat.
	async function reuseBlank(action) {
		const previousStarts = await page.evaluate(() => window.welcomeStarts);
		const after = wire.events.length;
		const sent = wire.sent.length;
		await action();
		await wire.wait(() => wire.sent.slice(sent).some(m => m.type === "new_chat") &&
			wire.events.slice(after).some(m => m.type === "snapshot" && m.state.runtime?.ready), "blank chat reuse");
		assert.equal(wire.id, nextId);
		await welcome.waitFor();
		await page.waitForFunction(previous => window.welcomeStarts === previous + 1, previousStarts);
	}
	await input.fill("/new");
	await reuseBlank(() => input.press("Enter"));
	assert(!wire.sent.some(m => m.type === "prompt" && m.text === "/new"));
	assert.equal(await input.inputValue(), "");
	await input.fill("Draft for the second conversation");
	await reuseBlank(newChat);
	assert.equal(await input.inputValue(), "Draft for the second conversation");
	assert.equal(await page.evaluate(() => window.welcomeStarts), 3, "only the three explicit opens replay the welcome");
	assert.equal(c.requests.length, 1);
	c.evidence.push("rejected command retained input, shortcut isolated drafts, /new reused the welcome page");
}, { browser: true });
