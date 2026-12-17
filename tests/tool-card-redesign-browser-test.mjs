import assert from "node:assert/strict";
import { leaveTaskPanel } from "./lib/open-task-panel.mjs";
import { readFileSync } from "node:fs";
import { captureClipboard, expandWork, openTool } from "./lib/chat-actions.mjs";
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
	assert.equal(await compress.locator(".execution-verb").innerText(), "Compressed context");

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
	assert.equal(await row("split-knowledge_sources").locator(".execution-verb").innerText(), "View knowledge sources");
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
await withSnapshotBrowser([["web", 1440, "zh"], ["web", 320, "en", "graphite"]], async ({ page, snapshot, sent, lang, respond }) => {
	const clipboard = await captureClipboard(page);
	const context = "# Goal\nRead the project without making changes.\n\n# Contract\n- Prioritize evidence\n- Include references";
	const tasks = ["ServerScout", "WebScout", "DesktopReleaseScout", "TestScout"].map((name, index) => ({
		agent: "scout", name, solutionSpace: "Read only", tools: ["read", "find"],
		task: "# Target\n" + "src/components/".repeat(25) + index + "\n\n# Change\n1. Outline the modules\n2. List the tests\n\n# Acceptance\n[Reference](about:blank) ![image](about:blank)",
	}));
	const args = { context, tasks };
	const launch = "Spawned 4 background agents\n\nDetails of all assignments";
	const [call, result] = pair("batch", "task", args, launch);
	// Order and role are not identities. A failed child must not hide the launch or attribute failure to its siblings.
	result.agents = tasks.map(({ name, task }, i) => ({
		id: name, name: "scout", task, parentToolCallId: "batch", status: i === 2 ? "failed" : "completed",
	})).reverse();
	result.jobs = result.agents.map(({ id, status }) => ({ id: "job-" + id, agentId: id, label: id, type: "task", status }));
	snapshot({ messages: [user, call, result] }, { agents: result.agents, jobs: result.jobs });
	const card = await openTool(page, "batch");
	const rows = card.locator(".tool-task");
	assert.equal(await card.locator(".tool-heading strong").innerText(), "Task assignments");
	assert.equal(await card.locator(".tool-context strong").innerText(), "Shared context");
	assert.equal(await card.locator(".tool-raw summary").innerText(), "Raw parameters");
	assert.equal(await card.locator(".tool-launch summary").innerText(), "Launch details");
	assert.deepEqual(await rows.locator(".tool-task-toggle strong").allTextContents(), tasks.map(item => item.name));
	assert.equal(await card.locator(".execution-agent").count(), 4);
	assert.equal(await card.locator(".execution-job").count(), 4);
	assert.equal(await rows.nth(2).locator(".execution-agent").getAttribute("data-status"), "failed");
	assert.equal(await card.locator(".execution-output[data-failed], pre:visible").count(), 0);
	assert(await card.evaluate(el => el.clientHeight < 480 && el.scrollWidth <= el.clientWidth + 1));
	const first = rows.first();
	await first.locator(".tool-task-toggle").press("Enter");
	assert.equal(await first.locator(".tool-task-body li").count(), 2);
	assert.equal(await first.locator("img, a").count(), 0);
	assert.match(await first.innerText(), /Read only[\s\S]*read, find/);
	await card.locator(".tool-context button").press("Space");
	assert.equal(await card.locator(".tool-context li").count(), 2);
	await card.locator(".execution-disclosure").click();
	assert.equal(await card.locator(".tool-task-shortcut").count(), 4);
	await openTool(page, "batch");
	await first.locator(".tool-task-body").waitFor();
	await card.locator(".execution-zoom").click();
	await page.locator("dialog.execution-reader .tool-context li").first().waitFor();
	await page.keyboard.press("Escape");
	await page.locator("dialog.execution-reader").waitFor({ state: "detached" });
	await first.locator(".tool-task-body").waitFor();
	await card.locator(".tool-raw summary").click();
	assert.equal(await card.locator(".tool-raw pre:visible").textContent(), JSON.stringify(args));
	await card.getByRole("button", { name: lang === "zh" ? "复制参数" : "Copy args", exact: true }).click();
	assert.equal(await clipboard(), JSON.stringify(args));
	await card.locator(".tool-raw summary").click();
	await card.locator(".tool-launch summary").click();
	assert.equal(await card.locator(".tool-launch pre:visible").textContent(), launch);
	await card.locator(".execution-controls > .copy-btn").click();
	assert.equal(await clipboard(), launch);
	respond("omp_activity", (message, reply) => {
		if (message.action === "transcript") reply({
			type: "omp_subagent_transcript", conversationId: message.conversationId, subagentId: message.id, requestId: message.requestId,
			messages: [{ role: "assistant", id: "reply-1", content: [{ type: "text", text: "Child response" }] }],
		});
	});
	await first.locator(".execution-agent").click();
	const childPanel = page.locator(".subagent-conversation[data-agent-id=ServerScout]");
	await childPanel.waitFor();
	await childPanel.getByText("Child response", { exact: true }).waitFor();
	assert.equal(await page.locator(".subagent-dock [role=tab][aria-selected=true]").textContent(), "ServerScout");
	assert.deepEqual(sent.filter(m => m.type === "omp_activity" && m.action === "transcript").map(m => m.id), ["ServerScout"]);
	await page.locator(".subagent-close, .drawer-right.open .fluid-drawer-close").click();
	await childPanel.waitFor({ state: "detached" });
	await first.locator(".execution-job").click();
	await page.locator(".activity-job:focus").filter({ hasText: "ServerScout" }).waitFor();
	await leaveTaskPanel(page);

	const params = { options: { limit: 0, disabled: false, cursor: null, filters: ["one", "two"] }, instructions: context };
	snapshot({ messages: [user, ...pair("custom", "custom_tool", params, "Result")] });
	const fields = (await openTool(page, "custom")).locator(".toolcall-parameters");
	await fields.locator(".tool-field-toggle").first().click();
	assert.deepEqual(await fields.locator("dl dl dd").allTextContents().then(values => values.slice(0, 3)), ["0", "false", "null"]);
	await fields.locator("dl dl .tool-field-toggle").click();
	assert.deepEqual(await fields.locator("dl dl dl dd").allTextContents(), ["one", "two"]);
	const source = fields.locator(".execution-parameter-title [aria-pressed]");
	await source.click();
	assert.equal(await fields.locator("pre").textContent(), JSON.stringify(params));
	await source.click();
	assert.equal(await fields.locator("pre").count(), 0);
	const json = ' { "found": 2, "files": [{ "path": "a.ts" }, { "path": "b.ts" }] } ';
	snapshot({ messages: [user, ...pair("mcp", "mcp__workspace__search", { query: "projects" }, json)] });
	const mcp = await openTool(page, "mcp");
	const outputPanel = mcp.locator(".execution-output");
	assert.equal(await outputPanel.locator("pre").count(), 0);
	await outputPanel.locator(".tool-field-toggle").click();
	assert.deepEqual(await outputPanel.locator("dl dl button").allTextContents(), ["a.ts", "b.ts"]);
	await outputPanel.locator(".execution-parameter-title button").click();
	await outputPanel.locator(".hljs-attr").first().waitFor();
	await mcp.locator(".execution-controls .copy-btn").click();
	assert.equal(await clipboard(), json);

	const items = Array.from({ length: 7 }, (_, i) => ({ content: "Read file " + i, status: "pending" }));
	const [steps, stepResult] = pair("steps", "todo_write", { phases: [{ name: "Audit", tasks: items }] }, "Updated");
	snapshot({ messages: [user, steps], isStreaming: true });
	const checklist = (await openTool(page, "steps")).locator(".tool-steps");
	assert.equal(await checklist.locator("[data-step]").count(), 5);
	await checklist.locator(".tool-fields-more").click();
	assert.equal(await checklist.locator("[data-step]").count(), 7);
	stepResult.todos = [{ phase: "Revised", text: "Read the index", status: "completed" }];
	snapshot({ messages: [user, steps, stepResult] });
	await checklist.locator("[data-step=completed]").waitFor();
	assert.equal(await checklist.locator("[data-step]").count(), 1, "committed steps replace the request");
	assert.equal(await checklist.locator("h4").textContent(), "Revised");

	const browserOutput = JSON.stringify({
		snapshot: "fixture", title: "Documentation", url: "https://example.test/docs", text: "Read this first",
		elements: [{ id: 1, role: "link", label: "Overview" }],
	});
	snapshot({ messages: [user, ...pair("browser", "embedded_browser", { action: "read" }, browserOutput)] });
	const browser = await openTool(page, "browser");
	const tabs = browser.getByRole("tab");
	await tabs.first().press("ArrowRight");
	await browser.locator(".snap-table").getByText("Overview").waitFor();
	await tabs.nth(1).press("End");
	assert.deepEqual(JSON.parse(await browser.locator(".snap-json").textContent()), JSON.parse(browserOutput));
	await browser.locator(".execution-controls .copy-btn").click();
	assert.equal(await clipboard(), browserOutput);
	await browser.locator(".execution-zoom").click();
	await page.locator(".execution-reader .snap-title").waitFor();
	await page.keyboard.press("Escape");
	await page.locator("dialog.execution-reader").waitFor({ state: "detached" });
	assert.equal(await tabs.last().getAttribute("aria-selected"), "true");

	const [partial] = pair("partial", "task", {});
	partial.content[0].argumentsText = '{"tasks":[';
	snapshot({ messages: [user, partial], isStreaming: true });
	const incomplete = await openTool(page, "partial");
	await incomplete.locator(".tool-raw summary").click();
	assert.equal(await incomplete.locator(".tool-raw pre").textContent(), partial.content[0].argumentsText);
	snapshot({ messages: [user, ...pair("ambiguous", "task", { tasks: [tasks[0], tasks[0]] }, "No result")] });
	const ambiguous = await openTool(page, "ambiguous");
	assert.equal(await ambiguous.locator(".tool-task").count(), 0);
	await ambiguous.locator(".tool-field-toggle").click();
	assert.equal(await ambiguous.locator("dl dl > div").count(), 2);

	const longText = "abcdef".repeat(300) + " final line";
	snapshot({ messages: [user,
		{ id: "provided", role: "assistant", content: [{ type: "serverTool", name: "web_search", preview: JSON.stringify(params) }] },
		{ id: "saved", role: "pythonExecution", content: [{ type: "bash", language: "python", command: "print(values)", output: longText }] },
	] });
	const provider = page.locator('[data-msg-id="provided"] .execution-local');
	await provider.locator("summary").click();
	assert.equal(await provider.locator("dt").count(), 2);
	assert.equal(await provider.locator(".execution-output").count(), 0, "provider previews are inputs");
	const saved = page.locator('[data-msg-id="saved"] .execution-local');
	await saved.locator("summary").click();
	assert.doesNotMatch(await saved.locator(".execution-output pre").innerText(), /final line/);
	await saved.locator(".execution-controls .copy-btn").click();
	assert.equal(await clipboard(), longText);
	await saved.locator(".execution-output .execution-more").click();
	assert.equal(await saved.locator(".execution-output pre").textContent(), longText);
	assert(!sent.some(m => m.type === "prompt"));
});
console.log("PASS tool readers, native assignments, nested arguments, JSON download, Wiki isolation, failed calls, jumps, locales and themes");
