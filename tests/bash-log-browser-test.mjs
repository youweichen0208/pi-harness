import assert from "node:assert/strict";
import { join } from "node:path";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";
import { captureClipboard, openTool } from "./lib/chat-actions.mjs";

const command = ["npm run check:lockfile", "npm run check:protocol", "npm run check:testenv", "npm run check:test-integrity",
	"npm run typecheck", "npm test", "npm run build", "npm run test:pi-contract",
	...["pi-tasks", "pi-remote", "extension-ui", "pi-subagent", "pi-plan", "pi-worker", "pi-job-safety", "pi-lifecycle"].map(name => "node tests/" + name + "-test.mjs")].join(" && ");
const output = Array.from({ length: 1907 }, (_, i) => [
	"PASS task output preserves stdout, stderr and the original exit code",
	"PASS manual checklist visible to the next turn, no synthetic messages on disk",
	"PASS background process tree cancel with no replay",
	"PASS the assistant can still answer a question while a command is running",
	"PASS the worker retains the last lines after the session is reopened",
	"PASS " + "very_long_identifier_".repeat(9),
	"", "  ✓ restored session state", "  ✓ no duplicate output",
][i % 9]).join("\n") + "\n";

await withSnapshotBrowser([["web", 1440, "en", "warm"], ["web", 390, "zh", "graphite"]], async ({ page, snapshot, width, sent }) => {
	const clipboard = await captureClipboard(page);
	{
		const name = "bash";
		const messages = [
			{ id: "u", role: "user", content: [{ type: "text", text: "Run checks" }] },
			{ id: "a-" + name, role: "assistant", content: [{ type: "toolCall", id: name, name, argumentsText: JSON.stringify({ command }) }] },
			{ id: "r-" + name, role: "toolResult", toolName: name, toolCallId: name, content: [{ type: "text", text: output }],
				details: { exitCode: 0 } },
		];
		snapshot({ messages });
		await page.locator('[data-tool-call-id="' + name + '"]').waitFor();
		const row = await openTool(page, name);
		assert.equal(await row.locator(".execution-input code").first().textContent(), command);
		await row.locator(".execution-zoom").click();
		const dialog = page.locator("dialog.execution-reader");
		await dialog.waitFor();
		const log = dialog.locator(".command-log");
		assert.equal(await log.count(), 1, "zoom opens the numbered Bash log");
		await log.locator('[data-line="1907"]').waitFor();
		assert.equal(await log.textContent(), output);
		assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		assert(await log.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight > el.clientHeight));
		const source = dialog.locator(".execution-input");
		await log.evaluate(el => el.scrollTop = el.scrollHeight - el.clientHeight - 120);
		await page.waitForTimeout(120);
		if (process.env.PI_UI_EVIDENCE_DIR) await dialog.screenshot({ path: join(process.env.PI_UI_EVIDENCE_DIR, name + "-" + width + ".png") });
		await source.locator(".copy-btn").click();
		assert.equal(await clipboard(), command);
		await dialog.locator(".execution-controls .copy-btn").click();
		assert.equal(await clipboard(), output);
		const fold = source.locator(".command-fold");
		const height = (await source.boundingBox()).height;
		await fold.click();
		assert((await source.boundingBox()).height > height);
		await fold.click();
		await dialog.locator(".execution-wrap").click();
		assert(await log.evaluate(el => el.scrollWidth > el.clientWidth));
		await dialog.locator(".execution-wrap").click();
		await log.evaluate(el => el.scrollTop = el.scrollHeight - el.clientHeight - 120);
		await page.waitForTimeout(120);
		await page.keyboard.press("Escape");
		await dialog.waitFor({ state: "detached" });
	}
	let unavailable = true;
	await page.route("**/api/tool-output?*", route => route.fulfill(unavailable ? { status: 404 } : { contentType: "text/plain", body: "entire saved output" }));
	snapshot({ messages: [
		{ id: "user", role: "user", content: [{ type: "text", text: "Check saved output" }] },
		{ id: "assistant", role: "assistant", content: [{ type: "toolCall", id: "saved", name: "bash", argumentsText: '{"command":"npm test"}' }] },
		{ id: "res", role: "toolResult", toolCallId: "saved", toolName: "bash", content: [{ type: "text", text: "excerpt", truncated: true }],
			toolOutputUrl: "/api/tool-output?toolCallId=saved&resultId=res" },
	] });
	await page.locator('[data-tool-call-id="saved"]').waitFor();
	const saved = await openTool(page, "saved");
	await saved.locator(".execution-zoom").click();
	const reader = page.locator("dialog.execution-reader");
	await reader.locator('[role="alert"]').waitFor();
	assert.equal(await reader.locator(".command-log").textContent(), "excerpt");
	unavailable = false;
	await reader.locator('[role="alert"] button').click();
	await reader.locator(".command-log").filter({hasText: "entire saved output"}).waitFor();
	await page.keyboard.press("Escape");
	await reader.waitFor({ state: "detached" });
	assert(!sent.some(m => m.type === "prompt"));
	console.log("PASS numbered command reader, wrap, copy and scroll at", width);
});
