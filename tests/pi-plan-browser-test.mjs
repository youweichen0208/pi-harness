import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call, nonce } from "./lib/pi-case-utils.mjs";

await offlineCase("browser questions, reload, review, execution model and folded planning history", async c => {
	const privateText = "Explore " + nonce(), title = "Review " + nonce();
	c.reply = (body, n) => {
		if (n === 1) return call("ask", { questions: [
			{ question: "Targets", context: "Choose all that apply", options: ["Mac", "Windows"], multi: true },
			{ question: "Notes" },
		] });
		if (n === 2) {
			for (const item of ["Mac", "Windows", "urgent", "check both"]) assert(JSON.stringify(body.messages).includes(item));
			return call("submit_plan", { title, text: "# " + title + "\n\nInspect both systems.\n\n## Checks\n\nCollect logs." });
		}
		if (n === 3) return "Ready for review";
		assert.equal(n, 4);
		const sent = JSON.stringify(body.messages);
		assert(sent.includes("## Original request") && sent.includes(privateText));
		assert(!sent.includes("Ready for review"), "planning replies stay out of the fresh context");
		assert(sent.includes("Validate logs"));
		return "Completed the plan";
	};
	const wire = await c.start({ cycleModels: true });
	const { page } = c.browser;
	const mode = page.locator(".pi-mode-picker");
	await mode.locator(".chip").click();
	await mode.getByText("Plan", { exact: true }).click();
	await wire.wait(() => wire.state.plan?.modes.plan, "plan mode");
	await c.browser.submit(privateText);
	const ask = page.locator(".pi-ask-card");
	await ask.getByText("Choose all that apply").waitFor();
	const option = label => ask.getByRole("button", { name: label, exact: true });
	const settled = () => page.locator('.pi-ask-card[aria-busy="false"]').waitFor();
	for (const label of ["Mac", "Windows"]) {
		await option(label).click();
		await settled();
		await ask.locator('[aria-pressed="true"]').filter({ hasText: label }).waitFor();
	}
	await option("Note").click();
	await ask.locator("input").fill("urgent");
	await option("Apply").click();
	await settled();
	await option("Save").click();
	await ask.getByText("urgent", { exact: true }).waitFor();
	await page.reload();
	await ask.getByText("urgent", { exact: true }).waitFor();
	await ask.locator(".pi-ask-step").filter({ hasText: "Notes" }).click();
	await ask.locator("input").fill("check both");
	assert.equal(await option("Submit").isDisabled(), false, "free-text draft enables Submit directly");
	await option("Submit").click();
	const card = page.locator(".pi-plan-card");
	await card.getByText(title, { exact: true }).first().waitFor();
	await wire.wait(() => !wire.state.isStreaming, "review ready");
	await card.getByRole("button", { name: "Edit plan", exact: true }).click();
	const source = card.locator(".pi-plan-source");
	await source.fill((await source.inputValue()).replace("Collect logs", "Validate logs"));
	await card.getByRole("button", { name: "Apply changes" }).click();
	const passage = card.locator(".pi-plan-body p").filter({ hasText: "Validate logs" });
	await passage.selectText();
	await passage.dispatchEvent("mouseup");
	await card.locator(".pi-plan-feedback").fill("check Windows");
	await card.locator(".pi-plan-submit").click();
	await card.locator(".pi-plan-notes").getByText("check Windows").waitFor();
	await card.locator(".pi-plan-notes .icon-btn").click();
	await card.locator(".pi-plan-notes").waitFor({ state: "hidden" });
	assert(await card.getByRole("radio").first().isChecked());
	const picker = card.locator("footer .pi-plan-picker");
	await picker.locator(".chip").click();
	await picker.locator(".dd-item").filter({ hasText: "-second" }).last().click();
	const oldId = wire.id;
	await card.getByRole("button", { name: "Approve and execute" }).click();
	await page.locator(".messages .msg-assistant").filter({ hasText: "Completed the plan" }).last().waitFor();
	const approval = wire.sent.filter(m => m.type === "pi_interaction" && m.action.action === "execute");
	assert.equal(approval.length, 1);
	assert(approval[0].action.execution.modelId.endsWith("-second"));
	assert.equal(wire.state.planParent, oldId);
	const history = page.locator(".plan-history");
	assert.equal(await history.getAttribute("open"), null);
	assert.equal(wire.sent.filter(m => m.type === "plan_history").length, 0);
	await history.locator("summary").click();
	await history.getByText(privateText, { exact: true }).waitFor();
	assert.equal(wire.sent.filter(m => m.type === "plan_history").length, 1);
	assert.equal(c.requests.length, 4);
}, { browser: true, maxRequests: 4 });

await offlineCase("browser Plan proposal starts read-only planning with one click", async c => {
	const title = "Proposed " + nonce(), reason = "Cross-cutting " + nonce();
	c.reply = (_, n) => n === 1 ? call("request_plan_mode", { reason })
		: n === 2 ? call("submit_plan", { title, text: "# " + title + "\n\nRead the manifest." }) : "Ready for review";
	const wire = await c.start();
	const { page } = c.browser;
	await c.browser.submit("Redesign the wire protocol");
	const ask = page.locator(".pi-ask-card");
	await ask.getByText("Switch to read-only Plan mode?").waitFor();
	await ask.getByText(reason).waitFor();
	assert.equal(await ask.getByRole("button", { name: "Submit", exact: true }).count(), 0, "one-click proposal hides disabled Submit");
	assert(!wire.state.plan?.modes.plan, "nothing is read-only before the click");
	await ask.getByRole("button", { name: "Enter Plan mode", exact: true }).click();
	await page.locator(".pi-plan-card").getByText(title, { exact: true }).first().waitFor();
	await ask.waitFor({ state: "hidden" });
	assert.equal(wire.state.plan.modes.plan, "active");
	assert.equal(c.requests.length, 3);
}, { browser: true, maxRequests: 3 });

await offlineCase("browser dismissing a Plan proposal with Escape keeps normal tools and ends proposals", async c => {
	c.reply = (_, n) => n === 1 || n === 3 ? call("request_plan_mode", { reason: "Large change " + n }) : "Continuing";
	const wire = await c.start();
	const { page } = c.browser;
	await c.browser.submit("Refactor everything");
	const ask = page.locator(".pi-ask-card");
	await ask.getByText("Switch to read-only Plan mode?").waitFor();
	await page.keyboard.press("Escape");
	await ask.waitFor({ state: "hidden" });
	await wire.wait(() => !wire.state.isStreaming, "run settled");
	assert(!wire.state.plan?.modes.plan);
	assert(wire.state.tools.includes("bash") && !wire.state.tools.includes("submit_plan"));
	await c.browser.submit("Refactor everything again");
	await wire.wait(() => c.requests.length === 4 && !wire.state.isStreaming, "second run settled");
	assert.equal(await ask.count(), 0, "a dismissed proposal never reopens");
	assert.equal(c.requests.length, 4);
}, { browser: true, maxRequests: 4 });
