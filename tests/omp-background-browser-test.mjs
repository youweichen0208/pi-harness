// A provider response is held until the UI and OMP agree the parent yielded.
// The scheduler, delivery, child transcript and on-disk restoration are native.
import assert from "node:assert/strict";
import { leaveTaskPanel } from "./lib/open-task-panel.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";
import { call, nonce } from "./lib/omp-case-utils.mjs";

await offlineCase("background", async c => {
	const gate = Promise.withResolvers();
	const label = "Check asynchronously " + nonce(), proof = "Job verified " + nonce();
	let parent = 0;
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (!input.includes(label)) {
			await gate.promise;
			return proof;
		}
		parent++;
		if (parent === 1) return call("task", { context: "Independent check", tasks: [
			{ agent: "scout", name: "Probe", task: "Verify file structure", solutionSpace: "Report the supplied result." },
		] });
		return input.includes(proof) ? "Done" : "Waiting for job";
	};
	const wire = await c.start();
	const page = c.browser.page;
	const turn = wire.turn(label, { browser: c.browser, timeout: 90000 });
	turn.catch(() => {});
	try {
		await wire.wait(() => wire.activity.pending && wire.state.isStreaming && parent === 2, "native job pending after parent yield", 65000);
		await page.locator(".waiting-label").getByText("Waiting for background work", { exact: true }).waitFor();
		const running = page.locator('.execution-tool[data-tool-state="background"]');
		await running.locator(".execution-agent").filter({ hasText: "Running" }).waitFor();
		await page.locator(".workspace-tasks-toggle").click();
		await page.locator('.activity-job[data-status="running"] .job-name').filter({ hasText: "Probe" }).waitFor();
		await page.locator(".workspace-tasks .overview-back").click();
		const overview = page.locator(".pane-overview");
		await overview.locator('[data-group="agents"] .overview-row').filter({ hasText: "Running" }).waitFor();
		const jobs = overview.locator('[data-group="jobs"]');
		await jobs.locator(".overview-count").filter({ hasText: "1" }).waitFor();
		assert.equal(await jobs.locator(".overview-heading").getAttribute("aria-expanded"), "false");
		await running.locator(".execution-job").click();
		await page.locator(".activity-job:focus").filter({ hasText: "Running in background" }).waitFor();
		await leaveTaskPanel(page);
		await page.locator(".msg-assistant").filter({ hasText: "Waiting for job" }).waitFor();
		await page.locator(".workspace-tasks-toggle").click();
		await page.locator(".workspace-tasks .overview-back").click();
		await overview.locator('[data-group="agents"] .overview-row').filter({ hasText: "Running" }).click();
		const activeChild = page.locator(".subagent-conversation[data-agent-id=Probe]");
		await activeChild.getByRole("textbox").waitFor();
		await activeChild.locator(".subagent-info button:enabled").waitFor();
		assert(await overview.isHidden());
	} finally {
		gate.resolve();
	}
	assert.equal(await turn, "Done");
	assert.equal(parent, 3);
	assert.equal(wire.activity.pending, false);
	const finished = page.locator(".subagent-conversation[data-agent-id=Probe]");
	await finished.getByRole("status").filter({ hasText: "Completed" }).waitFor();
	await finished.locator(".msg-assistant").filter({ hasText: proof }).waitFor();
	assert.equal(await finished.getByRole("textbox").count(), 0);
	await page.locator(".subagent-close").click();
	c.evidence.push("live child, independent job focus, waiting parent and one native wake-up");

	async function verify(page, wire) {
		const delivery = page.locator(".execution-delivery");
		await delivery.locator(".execution-status").filter({ hasText: "Completed" }).waitFor();
		assert.equal(await delivery.count(), 1);
		assert.equal(await delivery.locator(".execution-output").count(), 0);
		assert.equal(wire.messages.find(m => m.customType === "async-result")?.content[0]?.text, proof);
		const back = page.locator(".workspace-tasks .overview-back");
		const button = page.locator(".workspace-tasks-toggle");
		if (await button.getAttribute("aria-expanded") === "false") await button.click();
		if (await back.isVisible()) await back.click();
		const overview = page.locator(".pane-overview");
		await overview.locator('[data-group="agents"] .overview-row').filter({ hasText: "Completed" }).waitFor();
		const jobs = overview.locator('[data-group="jobs"]');
		await jobs.locator(".overview-heading").click();
		await jobs.locator(".overview-row").filter({ hasText: "Completed" }).waitFor();
		const action = page.locator(".execution-tool[data-tool-name=task]");
		await action.locator(".execution-agent").filter({ hasText: "Completed" }).click();
		const child = page.locator(".subagent-conversation[data-agent-id=Probe]");
		await child.filter({ hasText: "Completed" }).waitFor();
		assert.equal(await child.getByRole("button", { name: "Steer agent" }).count(), 0);
		await child.locator(".msg-assistant").filter({ hasText: proof }).waitFor({ timeout: 4500 });
		await page.locator(".subagent-close").click();
		await child.waitFor({ state: "detached" });
		await action.locator(".execution-job").filter({ hasText: "Completed" }).click();
		const job = page.locator(".activity-job:focus").filter({ hasText: "Completed" });
		await job.getByRole("button", { name: "Back to chat" }).click();
		await delivery.locator(".execution-output pre").filter({ hasText: proof }).waitFor();
		assert.doesNotMatch(await page.locator(".messages").innerText(), /system-notice|task-result|agent:\/\/|Complete assignment thoroughly/);
	}
	await verify(page, wire);
	const requests = c.requests.length;
	const restored = await c.restart();
	await restored.wait(() => restored.id === wire.id && restored.messages.length === wire.messages.length, "restored child and job");
	await verify(c.browser.page, restored);
	assert.equal(c.requests.length, requests);
	c.evidence.push("child status, child transcript and job output before and after restart, no resubmission");
}, { browser: true });
