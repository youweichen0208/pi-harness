// The native ask tool uses a structured form. Test both delivery and Escape.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";
import { call } from "./lib/omp-case-utils.mjs";
import { resultFor } from "./lib/omp-workbench.mjs";

await offlineCase("questionnaire", async c => {
	const html = '<form><fieldset><legend>1+1</legend><label><input type="radio" name="answer" value="2">Two</label>' +
		'<label><input type="radio" name="answer" value="3">Three</label></fieldset></form>';
	c.reply = (_, n) => n === 2 ? "The operator picked two" : call("ask", { html });
	const wire = await c.start();
	const { page } = c.browser;
	const form = page.locator('.main .dialog-inline[data-dialog-kind="form"]');
	const open = async () => {
		const before = wire.events.length;
		await c.browser.submit("Please collect a choice");
		const dialog = await wire.wait(() => wire.events.slice(before).find(e => e.type === "dialog" && e.kind === "form"), "ask form");
		await form.waitFor();
		assert.equal(dialog.conversationId, wire.id);
		assert.match(await form.innerText(), /1\+1/);
		const select = form.locator('select[name="answer"]');
		assert.deepEqual((await select.locator("option").allTextContents()).filter(Boolean), ["Two", "Three"]);
		const [panel, input, list] = await Promise.all([form, page.locator(".inputbar"), page.locator(".messages")].map(el => el.boundingBox()));
		assert(panel && input && panel.y + panel.height <= input.y + 2 && list?.height > 0, "inline questionnaire leaves chat visible");
		return dialog;
	};
	const first = await open();
	await form.locator('select[name="answer"]').selectOption("2");
	await form.locator('button[type="submit"]').click();
	await form.waitFor({ state: "detached" });
	await wire.wait(() => !wire.state.isStreaming && wire.activity.events.some(e => e.name === "session_settled"), "answer settled");
	assert(wire.sent.some(e => e.type === "dialog_response" && e.id === first.id && e.value?.answer === "2"));
	resultFor(wire.messages, "ask", { contains: "User answers" });
	await c.browser.answerVisible("The operator picked two");
	const second = await open();
	assert.notEqual(first.id, second.id);
	const before = wire.events.length;
	assert(await form.evaluate(el => el.contains(document.activeElement)), "the questionnaire must receive keyboard focus");
	await page.keyboard.press("Escape");
	assert(!wire.sent.some(m => m.type === "abort"), "Escape in a form is not a composer abort");
	await form.waitFor({ state: "detached" });
	await wire.wait(() => !wire.state.isStreaming && wire.events.slice(before).some(e => e.type === "dialog_closed" && e.id === second.id), "cancellation");
	assert(wire.sent.some(e => e.type === "dialog_response" && e.id === second.id && e.value === null));
	assert.equal(c.requests.length, 3);
	c.evidence.push("native ask tool, inline form, model received answer, Escape cancelled second question");
}, { browser: true });
