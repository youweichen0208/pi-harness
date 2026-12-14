// Only OMP may retry a provider request. Test one successful retry and cancel
// the next from the activity panel during native backoff.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";
import { textOf } from "./lib/omp-workbench.mjs";

await offlineCase("retry", async c => {
	// A stream that fails before any visible text is safe for OMP to retry.
	const failure = { text: "", streamError: true };
	c.reply = (_, n) => [failure, "after retry", failure, "fresh reply"][n - 1];
	const wire = await c.start({ settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 4500, modelFallback: false } } });
	const { page } = c.browser;
	const seen = type => wire.activity.events.filter(e => e.name === type).length;
	const retrying = n => wire.wait(() => seen("auto_retry_start") === n && wire.activity.retrying, "native retry " + n);
	await c.browser.submit("First request");
	await retrying(1);
	assert.equal(c.requests.length, 1);
	await wire.wait(() => !wire.state.isStreaming && !wire.activity.retrying && textOf(wire.messages.at(-1)) === "after retry", "retried reply");
	assert.equal(seen("auto_retry_end"), 1);
	assert.equal(c.requests.length, 2);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
	assert(!wire.state.errorMessage);
	c.evidence.push("in-stream 529 error, one OMP retry, no duplicate user message");
	await openTaskPanel(page, "en");
	const activity = page.locator(".omp-activity");
	await c.browser.submit("Cancel during recovery");
	await retrying(2);
	await page.locator(".activity-panel > header select").selectOption("session");
	await activity.getByRole("button", { name: "Stop retrying" }).click();
	await wire.wait(() => seen("auto_retry_end") === 2 && !wire.activity.retrying && !wire.state.isStreaming, "retry cancelled");
	assert.equal(c.requests.length, 3);
	await page.keyboard.press("Escape");
	await activity.waitFor({ state: "hidden" });
	assert.equal(await wire.turn("New instruction", { browser: c.browser }), "fresh reply");
	assert.equal(c.requests.length, 4);
	assert.equal(wire.sent.filter(m => m.type === "prompt").length, 3);
	assert.equal(wire.sent.filter(m => m.type === "omp_activity" && m.action === "abort_retry").length, 1);
	c.evidence.push("cancelled scheduled retry via browser, next turn ran once");
}, { browser: true });
