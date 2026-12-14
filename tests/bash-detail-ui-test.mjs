import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { captureClipboard, jumpToTool, openTool } from "./lib/chat-actions.mjs";

const question = { id: "user", role: "user", content: [{ type: "text", text: "Run the script" }] };
const call = (id, command) => ({ type: "toolCall", id, name: "bash", argumentsText: JSON.stringify({ command }) });
const result = (id, text, exitCode = 0) => ({
	id: "result-" + id, role: "toolResult", toolCallId: id, toolName: "bash", isError: !!exitCode, details: { exitCode }, content: [{ type: "text", text }],
});
const command = "python3 - <<'PY'\n" + Array.from({ length: 12 }, (_, i) => "print(" + i + ")").join("\n") + "\nPY";
const lines = Array.from({ length: 20 }, (_, i) => [
	" web/src/styles.css | 208 +++++---",
	" 2 files changed, 196 insertions(+), 34 deletions(-)",
	"AssertionError [ERR_ASSERTION]: expected true",
	"    at file:///tmp/test.mjs:91:2",
][i] ?? "output " + i + " " + "long-output ".repeat(20));

await withSnapshotBrowser([["web", 1440, "zh"]], async ({ page, snapshot }) => {
	const clipboard = await captureClipboard(page);
	const show = async (id, cmd, output, exit = 0) => {
		snapshot({ messages: [question, { id: "a-" + id, role: "assistant", content: [call(id, cmd)] }, result(id, output, exit)] });
		await page.locator('.execution-tool[data-tool-call-id="' + id + '"]').waitFor();
		return openTool(page, id);
	};
	const allText = async row => (await row.locator(".bash-output-raw").allTextContents()).join("\n");
	const mode = async (width, theme) => {
		await page.setViewportSize({ width, height: 940 });
		await page.evaluate(theme => {
			document.documentElement.dataset.appearance = theme;
			document.documentElement.dataset.theme = theme === "dark" ? "graphite" : "warm";
		}, theme);
	};
	const first = await show("bash1", command, lines.join("\n"));
	const toggle = first.locator(".execution-disclosure");
	await toggle.press("Tab");
	await page.keyboard.press("Shift+Tab");
	assert(await toggle.evaluate(el => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none"));
	await toggle.press("Enter");
	assert.equal(await toggle.getAttribute("aria-expanded"), "false");
	await toggle.press("Enter");
	const card = first.locator(".execution-details");
	assert.equal(await card.locator(".execution-controls strong").textContent(), "bash");
	assert.equal(await card.locator(".bash-output-raw").first().textContent(), lines[0]);
	assert.equal(await card.locator(".bash-color-add,.bash-color-delete").count(), 0);
	assert.equal(await card.locator(".bash-output-line.error").count(), 1);
	assert.equal(await first.getAttribute("data-tool-state"), "success", "error-looking output cannot override exit 0");
	for (const node of [card.locator(".execution-input code").first(), card.locator(".bash-output-lines")]) {
		const style = await node.evaluate(el => {
			const s = getComputedStyle(el);
			return [s.fontFamily, s.fontSize, s.fontWeight, s.lineHeight, s.borderTopWidth, s.borderRadius];
		});
		assert.match(style[0], /JetBrains Mono/);
		assert.deepEqual(style.slice(1), ["12.5px", "400", "20px", "0px", "0px"]);
	}
	assert.equal(await card.locator(".execution-input code").count(), 12);
	assert.equal(await card.locator(".execution-input code").first().textContent(), "python3 - <<'PY'");
	await card.locator(".execution-input .copy-btn").click();
	assert.equal(await clipboard(), command, "copy command is independent of the preview limit");
	await card.locator(".execution-input .execution-more").click();
	assert.equal((await card.locator(".execution-input code").allTextContents()).join("\n"), command);
	assert.equal(await card.locator(".bash-output-line").count(), 8);
	await card.locator(".bash-output-gap-button").click();
	assert.equal(await allText(first), lines.join("\n"));
	for (const theme of ["light", "dark"]) for (const width of [1440, 375]) {
		await mode(width, theme);
		assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		assert.deepEqual(await first.evaluate(el => {
			const s = getComputedStyle(el);
			return [s.borderLeftWidth, s.borderTopWidth, s.boxShadow];
		}), ["0px", "0px", "none"]);
		const insets = await first.evaluate(el => {
			const outer = el.getBoundingClientRect();
			const inner = el.querySelector(".execution-details").getBoundingClientRect();
			return [inner.left - outer.left, outer.right - inner.right];
		});
		assert(insets[0] >= 0 && Math.abs(insets[1] - insets[0]) <= 1, "Shell stays inside its row at " + width + "px");
		assert(await card.locator(".execution-input code").first().evaluate(el => [...el.querySelectorAll("span")].some(token =>
			getComputedStyle(token).color !== getComputedStyle(el).color)));
	}
	const wrap = card.locator(".execution-wrap");
	assert.equal(await wrap.getAttribute("aria-pressed"), "false");
	assert(await card.locator(".bash-output-lines").evaluate(el => el.scrollWidth > el.clientWidth));
	await wrap.click();
	assert.equal(await wrap.getAttribute("aria-pressed"), "true");
	assert(await card.locator(".bash-output-lines").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await card.locator(".execution-input .execution-more").click();
	await card.locator(".bash-output-more").click();
	await jumpToTool(page, "a-bash1", "bash1");
	await card.locator(".execution-output > pre").waitFor();
	assert.equal((await card.locator(".execution-input code").allTextContents()).join("\n"), command);
	assert.equal(await card.locator(".execution-output > pre").textContent(), lines.join("\n"));

	for (const [cmd, text, kind] of [
		['rg -n "目录" docs/a.md', "3:正文 **强调**\n7:  第二条", "search"],
		["python3 - <<'PY'\nprint('css ok')\nPY\nrg -n x src/a.ts", "css ok\n299:const x = 1;", "mixed"],
		["cat src/a.ts", 'import { randomUUID } from "node:crypto";', "code"],
		["cat README.md", "# Heading\n\nReadable **document**", "markdown"],
		["curl localhost", '{"id":9007199254740993,"items":[1,2,3]}', "json"],
		['npm test 2>&1 | rg -n "Test Files|Tests" | head -3', "3:> node --test\n25:> check:design\n33: Test Files 182 passed (182)", "pipeline"],
		["rg -n value src", "lib/c.ts:44:    const value = 2;", "filename"],
		["git status --short", " M app.ts\n?? README.md\nM  path with spaces.ts", "git"],
	]) {
		const row = await show(kind, cmd, text);
		assert.equal((await row.locator(".execution-input code").allTextContents()).join("\n"), cmd);
		assert.equal(await allText(row), text, "preserve the actual shell output for " + kind);
		assert.equal(await row.locator(".execution-output h1,.execution-output .hljs").count(), 0);
		assert.equal(await row.getByRole("button", { name: "原始输出", exact: true }).count(), 0);
		assert(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await row.locator(".execution-controls .copy-btn").click();
		assert.equal(await clipboard(), text);
	}
	const log = Array.from({ length: 18 }, (_, i) => i === 9 ? "error: intermediate failure" : "line " + i);
	const mixed = await show("batch", "echo log; rg -n x src/a.ts", log.join("\n"));
	const collapsed = await allText(mixed);
	assert.match(collapsed, /intermediate failure/);
	assert.doesNotMatch(collapsed, /line 11/);
	await mixed.locator(".bash-output-gap-button").first().click();
	assert.equal(await allText(mixed), log.join("\n"));
	await mixed.locator(".bash-output-more").click();
	assert.equal(await allText(mixed), collapsed);

	// #167. Repeated thinking and model/tool cycles have one disclosure.
	const cycles = Array.from({ length: 13 }, (_, i) => {
		const calls = [0, 1].map(n => call("cycle-" + i + "-" + n, "echo cycle-" + i + "-" + n));
		return [{ id: "cycle-" + i, role: "assistant", content: [{ type: "thinking", thinking: "Check " + i, durationMs: 1000 }, ...calls] },
			...calls.map(call => result(call.id, "ok"))];
	}).flat();
	snapshot({ messages: [question, ...cycles] });
	const summary = page.locator(".execution-summary");
	await summary.waitFor();
	assert.equal(await page.locator(".execution").count(), 1);
	assert.equal(await summary.innerText(), "Ran commands");
	assert.equal(await page.locator(".execution-tool").count(), 0);
	for (const theme of ["light", "dark"]) for (const width of [1440, 375]) {
		await mode(width, theme);
		assert((await summary.boundingBox()).height < 48);
	}
	await summary.press("Enter");
	assert.equal(await page.locator(".execution-tool:visible").count(), 26);
	assert.equal(await page.locator(".execution-thinking:visible").count(), 13);
	const repeated = await openTool(page, "cycle-0-1");
	assert.equal(await allText(repeated), "ok");
	await repeated.locator(".execution-disclosure").press("Enter");
	assert.equal(await repeated.locator(".execution-output").count(), 0);
	await summary.click();
	assert.equal(await page.locator(".execution-tool").count(), 0);
	const last = await jumpToTool(page, "cycle-12", "cycle-12-1");
	await last.locator(".execution-details").waitFor();
	assert.equal(await page.locator(".execution-tool").count(), 26);
	assert.equal(await page.locator(".execution-details").count(), 1);

	const failedCommand = 'cd /workspace && echo "i18n keys parity" && grep -n ' + "locale_".repeat(48);
	const failed = await show("failed-review", failedCommand, "Checking translation keys", 1);
	await failed.getByRole("button", { name: "复制报错" }).click();
	assert.equal(await clipboard(), "Checking translation keys");
	assert.equal(await failed.locator(".execution-exit").textContent(), "exit 1");
	await failed.locator(".execution-wrap").click();
	for (const [width, theme] of [[375, "dark"], [1440, "light"]]) {
		await mode(width, theme);
		assert(await failed.locator(".execution-code").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	}
});
console.log("PASS exact shell source, wrapping, error lines, raw output, grouped cycles and search jumps");
