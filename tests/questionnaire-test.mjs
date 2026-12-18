// Questions also work in Normal mode. Focus follows a new question from
// the empty composer, and Escape only cancels the question that has focus.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call } from "./lib/pi-case-utils.mjs";
import { resultFor } from "./lib/pi-workbench.mjs";

await offlineCase("questionnaire", async c => {
	c.reply = (_, n) => n === 2 ? "The operator picked two" : n === 4 ? "Question cancelled"
		: call("ask", { questions: [{ question: "1+1", options: ["Two", "Three"] }] });
	const wire = await c.start();
	const { page } = c.browser;
	const form = page.locator(".pi-ask-card");
	const open = async () => {
		await c.browser.submit("Please collect a choice");
		await form.waitFor();
		const panel = wire.state.plan.panel;
		assert.match(await form.innerText(), /1\+1/);
		assert.deepEqual(await form.locator(".pi-ask-option").allTextContents(), ["Two", "Three", "Other…"]);
		const [card, input, list] = await Promise.all([form, page.locator(".inputbar"), page.locator(".messages")].map(el => el.boundingBox()));
		assert(card && input && card.y + card.height <= input.y + 2 && list?.height > 0, "inline questionnaire leaves chat visible");
		return panel.form.id;
	};
	const first = await open();
	await form.getByRole("button", { name: "Two", exact: true }).click();
	await form.locator('[aria-pressed="true"]').filter({ hasText: "Two" }).waitFor();
	await form.locator(".pi-ask-action.primary").click();
	await form.waitFor({ state: "detached" });
	await wire.wait(() => !wire.state.isStreaming && wire.activity.events.some(e => e.name === "agent_settled"), "answer settled");
	assert(wire.sent.some(e => e.type === "pi_interaction" && e.action.id === first + "/submit"));
	resultFor(wire.messages, "ask", { contains: "Two", requests: c.requests });
	await c.browser.answerVisible("The operator picked two");
	const second = await open();
	assert.notEqual(first, second);
	assert(await form.evaluate(el => el.contains(document.activeElement)), "the questionnaire must receive keyboard focus");
	await page.keyboard.press("Escape");
	await form.waitFor({ state: "detached", timeout: 4000 });
	assert(!wire.sent.some(m => m.type === "abort"), "Escape in a form is not a composer abort");
	await c.browser.answerVisible("Question cancelled", 2);
	assert(wire.sent.some(e => e.type === "pi_interaction" && e.action.id === second + "/cancel"));
	resultFor(wire.messages, "ask", { contains: "cancelled", requests: c.requests });
	assert.equal(c.requests.length, 4);
	c.evidence.push("inline ask, model received answer, Escape cancelled second question");
}, { browser: true });
