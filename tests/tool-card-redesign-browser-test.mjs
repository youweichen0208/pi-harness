import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expandWork, openTool } from "./lib/chat-actions.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

const output = JSON.stringify({
	workspace: { id: "fixture", name: "pi-harness" },
	sources: Array.from({ length: 8 }, (_, i) => ({ id: "repo:" + i, name: "Repository " + i })),
});
const user = { id: "u", role: "user", content: [{ type: "text", text: "分析项目来源" }] };
function pair(id, name, args, text = output, isError = false, truncated = false) {
	return [
		{ id: "a-" + id, role: "assistant", content: [{ type: "toolCall", id, name, argumentsText: JSON.stringify(args) }] },
		{ id: "r-" + id, role: "toolResult", toolCallId: id, toolName: name, isError, content: [{ type: "text", text, truncated }] },
	];
}
const knowledge = [
	["knowledge_sources", {}], ["source_list", { sourceId: "repo" }],
	["source_read", { sourceId: "repo", path: "src/main.ts" }],
	["source_search", { sourceId: "repo", query: "main" }],
	["knowledge_investigate", { tasks: [{ question: "Verify the source" }] }],
	["knowledge_write", { path: "notes/verified.md", text: "# Verified knowledge" }],
	["source_report", { findings: [{ finding: "Verified", evidenceIds: ["ev_1"] }] }],
];

await withSnapshotBrowser([["web", 1440, "zh"], ["win32", 390, "en", "graphite"]], async ({ page, snapshot, lang, width }) => {
	const row = id => page.locator('.execution-tool[data-tool-call-id="' + id + '"]');
	const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	const show = (...messages) => snapshot({ messages: [user, ...messages] });
	const appearance = async mode => page.evaluate(mode => {
		document.documentElement.dataset.appearance = mode;
		document.documentElement.dataset.theme = mode === "dark" ? "graphite" : "warm";
	}, mode);
	show(...pair("sources", "fixture_new_tool", { action: "get" }));
	const card = row("sources");
	await card.waitFor();
	for (const theme of ["light", "dark"]) {
		await appearance(theme);
		assert.equal(await card.locator(".execution-verb").evaluate(el => getComputedStyle(el).color),
			await card.evaluate(el => getComputedStyle(el).color), "action names share the execution color");
	}
	assert.equal(await card.locator(".execution-verb").textContent(), "fixture_new_tool");
	assert.equal(await card.locator(".execution-subject").textContent(), "get");
	const nameBox = await card.locator(".execution-verb").boundingBox();
	const actionBox = await card.locator(".execution-subject").boundingBox();
	assert(actionBox.x >= nameBox.x + nameBox.width && actionBox.y < nameBox.y + nameBox.height);
	assert.equal(await card.locator(".execution-disclosure").getAttribute("aria-expanded"), "false");
	assert.equal(await card.evaluate(el => getComputedStyle(el).borderLeftWidth), "0px");
	await card.locator(".execution-disclosure").press("Enter");
	await card.locator(".hljs-attr").first().waitFor();
	const toggle = card.locator(".execution-output .execution-more");
	assert.equal(await toggle.getAttribute("aria-expanded"), "false");
	assert.doesNotMatch(await card.locator(".execution-output pre").textContent(), /Repository 7/);
	await toggle.click();
	assert.match(await card.locator(".execution-output pre").innerText(), /Repository 7/);
	await toggle.press("Enter");
	const downloadEvent = page.waitForEvent("download");
	await card.getByRole("button", { name: lang === "zh" ? "下载完整输出" : "Download full output", exact: true }).click();
	const download = await downloadEvent;
	assert.equal(download.suggestedFilename(), "tool-output.json");
	assert.equal(readFileSync(await download.path(), "utf8"), output, "download keeps the exact source, including whitespace");
	await fits();

	const lines = ["Request source reference only. ".repeat(24), ...Array.from({ length: 55 }, (_, i) => "Entry " + i)].join("\n");
	show(...pair("hist", "fixture_history", { limit: 3000 }, lines));
	const history = await openTool(page, "hist");
	assert.equal(await history.locator(".execution-status").count(), 0);
	const preview = history.locator(".execution-output pre");
	assert(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert.equal(await preview.evaluate(el => getComputedStyle(el).lineHeight), "20px");
	assert.equal(await preview.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
	await history.locator(".execution-more").click();
	assert.match(await preview.innerText(), /Entry 54/);
	show(...pair("error", "fixture_history", { limit: 1 }, '{"error":"Revision conflict","revision":6,"active":true}', true));
	const failure = row("error");
	await failure.locator(".execution-error").waitFor();
	assert.equal(await failure.locator(".execution-error").innerText(), "Revision conflict");
	assert.equal(await failure.locator(".execution-more").count(), 0);
	const palettes = [];
	for (const theme of ["light", "dark"]) {
		await appearance(theme);
		const colors = await Promise.all([".hljs-attr", ".hljs-string", ".hljs-number", ".hljs-literal", ".execution-error"].map(selector =>
			failure.locator(selector).first().evaluate(el => getComputedStyle(el).color)));
		assert(new Set(colors).size >= 4, JSON.stringify(colors));
		assert.equal(colors[4], await failure.locator(".execution-status").evaluate(el => getComputedStyle(el).color));
		palettes.push(colors);
	}
	assert.notDeepEqual(...palettes);

	const title = "检查 server/app/services/" + "composition_images_".repeat(8) + ".py 及其测试";
	show(...pair("todo", "todo", { op: "done", phase: "Review" }, title));
	const todo = await openTool(page, "todo");
	assert.equal(await todo.locator(".execution-verb").textContent(), "Updated steps");
	assert.equal(await todo.locator(".execution-output pre").textContent(), title);
	assert(await todo.locator(".execution-output").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	show(...pair("compress", "compress", {}, output, false, true));
	const compress = await openTool(page, "compress");
	assert.equal(await compress.getByRole("button", { name: /下载完整输出|Download full output/ }).count(), 0);
	assert.equal(await compress.locator(".trunc-note").count(), 1);
	assert.equal(await compress.locator(".execution-verb").innerText(), "compress");

	// A single native message can mix an extension and restricted Wiki actions.
	const batch = knowledge.map(([name, args]) => pair(name, name, args));
	const [call, result] = pair("plain", "fixture_extension", {});
	call.content.push(...batch.flatMap(([a]) => a.content));
	show(call, result, ...batch.map(([, r]) => r));
	const summary = page.locator(".execution-summary");
	await summary.waitFor();
	assert.equal(await summary.getAttribute("aria-expanded"), "false");
	assert.equal(await page.locator(".knowledge-tool").count(), 0);
	await summary.click();
	await page.locator(".knowledge-tool").first().waitFor();
	assert.equal(await page.locator(".knowledge-tool").count(), knowledge.length);
	assert.equal(await page.locator(".execution-tool:not(.knowledge-tool)").count(), 1);
	for (const [name] of knowledge) {
		const tool = row(name);
		assert.equal(await tool.getAttribute("data-tool-name"), name);
		assert.doesNotMatch(await tool.innerText(), /source_|knowledge_|Repository 0|Verified knowledge/);
		assert.equal(await tool.evaluate(el => getComputedStyle(el).marginBottom), "0px");
		assert.equal(await tool.locator("button, a, .toolcall-parameters, .execution-output, pre").count(), 0);
		assert.equal(await tool.evaluate(el => getComputedStyle(el).borderLeftWidth), "0px");
	}
	await fits();

	// #203. Calls from separate messages stay compact. A failed source
	// remains visible even when both neighboring groups have been folded.
	show(...knowledge.flatMap(([name, args], i) => pair("split-" + name, name, args, output, i === 3)));
	const failed = row("split-source_search");
	await failed.waitFor();
	assert.match(await failed.innerText(), /Failed|执行失败/);
	assert.equal(await summary.count(), 2);
	assert.equal(await page.locator(".knowledge-tool").count(), 1);
	const target = "split-source_read";
	await page.evaluate(id => window.dispatchEvent(new CustomEvent("pi:jump-tool", {
		detail: { messageId: "a-" + id, toolCallId: id },
	})), target);
	await row(target).waitFor();
	assert.equal(await row(target).locator(".execution-output").count(), 0);
	await expandWork(page);
	assert.equal(await row("split-knowledge_sources").locator(".execution-verb").innerText(), lang === "zh" ? "查看知识来源" : "View knowledge sources");
	for (const theme of ["light", "dark"]) {
		await appearance(theme);
		const boxes = await page.locator(".knowledge-tool").evaluateAll(nodes => nodes.map(el => {
			const box = el.getBoundingClientRect();
			return { top: box.top, bottom: box.bottom, group: el.closest(".execution").dataset.work };
		}));
		assert.equal(boxes.length, knowledge.length);
		for (let i = 1; i < boxes.length; i++) if (boxes[i].group === boxes[i - 1].group) {
			assert(boxes[i].top - boxes[i - 1].bottom <= 10.5, "knowledge steps do not stack margins");
		}
		await fits();
	}
	snapshot({ messages: [user, pair("long", "diagnostic_".repeat(20), {})[0]], isStreaming: true });
	const pending = row("long");
	await pending.waitFor();
	assert.equal(await pending.getAttribute("data-tool-state"), "queued");
	assert.equal(await pending.locator(".execution-status").count(), 1, "queued has a distinct state");
	assert(await pending.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "long tool name at " + width);
	await fits();
});
console.log("PASS native extension results, JSON color and download, Wiki isolation, failed calls, jumps, locales and themes");
