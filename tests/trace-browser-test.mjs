import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { scrubHostEnv } from "./lib/test-env.mjs";
import { handoffReadInstruction, handoffReadTool } from "../dist/server/handoff.js";

scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-trace-browser-"));
const agent = join(root, "agent"), data = join(root, "data"), work = join(root, "work");
for (const directory of [agent, data, work]) mkdirSync(directory, { recursive: true });
let browser, harness, fixtureError, modelRequests = 0;
const chunk = (res, delta, finishReason = null) => res.write(`data: ${JSON.stringify({ id: "trace-ui", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
const attack = `TRACE_DONE </pre><script>globalThis.__traceExportExecuted=true</script><iframe src="https://invalid.example"></iframe><meta http-equiv="refresh" content="0;url=https://invalid.example"><img src=x onerror=alert(1)><a href="javascript:alert(1)">click</a>`;
const escapedAttack = attack.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const model = createServer((req, res) => { void (async () => {
	let raw = ""; for await (const part of req) raw += part;
	const body = JSON.parse(raw); modelRequests++;
	const text = body.messages.map(message => typeof message.content === "string" ? message.content : JSON.stringify(message.content)).join("\n");
	const hasToolResult = body.messages.some(message => message.role === "tool");
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }); res.flushHeaders();
	if (text.includes("Return Markdown with these exact level-two headings")) {
		const summary = ["Intent", "Decisions", "Progress", "References", "Verification", "Pending", "Next Action", "Suggested Skills"].map(h => "## " + h + "\nNone").join("\n");
		chunk(res, { role: "assistant", content: summary });
		chunk(res, {}, "stop"); res.end("data: [DONE]\n\n"); return;
	}
	if (body.tools?.some(tool => (tool.function?.name ?? tool.name) === handoffReadTool) && text.includes(handoffReadInstruction)) {
		chunk(res, { role: "assistant", content: "" });
		chunk(res, { tool_calls: [{ index: 0, id: `handoff-${Date.now()}`, type: "function", function: { name: handoffReadTool, arguments: "{}" } }] });
		chunk(res, {}, "tool_calls"); res.end("data: [DONE]\n\n"); return;
	}
	if (text.includes("HOLD_TRACE")) {
		chunk(res, { role: "assistant", content: "Holding this run open." });
		await new Promise(resolve => req.once("close", resolve));
		return;
	}
	if (!hasToolResult) {
		chunk(res, { role: "assistant", content: "" });
		chunk(res, { tool_calls: [{ index: 0, id: `call-${Date.now()}`, type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "node -e \"setTimeout(() => process.exit(0), 50)\"" }) } }] });
		chunk(res, {}, "tool_calls");
	} else {
		chunk(res, { role: "assistant", content: text.includes("AFTER_HANDOFF") ? "HANDOFF_READ_COMPLETE" : attack });
		chunk(res, {}, "stop");
	}
	res.end("data: [DONE]\n\n");
})().catch(error => { fixtureError ??= error; res.destroy(error); }); });

async function restart(env = {}) {
	const port = harness?.port;
	await harness?.stop();
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: work, PI_WEB_DATA_DIR: data, PI_CODING_AGENT_DIR: agent, ...env }, ...(port ? { nextPort: () => port } : {}) });
	return harness.port;
}
async function send(page, text) {
	const input = page.locator(".inputbox textarea");
	await input.fill(text);
	await page.locator(".composer-action.send").click();
}
async function openTrace(page) {
	await send(page, "/trace");
	await page.locator(".trace-workbench").waitFor();
}
async function reload(page, port) {
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator(".inputbox textarea").waitFor();
	await page.waitForFunction(() => !document.querySelector(".inputbox textarea")?.disabled);
}

try {
	const modelPort = await listenIsolated(model);
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${modelPort}`, apiKey: "fixture", models: [{ id: "fixture", input: ["text"], contextWindow: 100000, maxTokens: 4096 }] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [], defaultProvider: "fixture", defaultModel: "fixture", retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: "off" }));
	const port = await restart();
	browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
	const errors = []; page.on("pageerror", error => errors.push(error.message));
	await reload(page, port);
	await send(page, "Run the trace tool fixture. CODEHUB_TOKEN=fake-browser-secret");
	await page.locator(".msg-assistant").filter({ hasText: "TRACE_DONE" }).waitFor();
	await openTrace(page);
	await page.locator(".trace-run-list > button").waitFor();
	assert.equal(await page.locator(".trace-run-list > button").count(), 1);
	assert.equal(await page.locator(".trace-span-model").count(), 2);
	assert.equal(await page.locator(".trace-span-tool").count(), 1);
	assert(await page.locator(".trace-span-host").count() > 0);
	assert.match(await page.locator(".trace-aggregate-grid").innerText(), /总运行时间/);
	await page.getByRole("button", { name: "详情", exact: true }).click();
	await page.locator(".wf-detail").waitFor();
	assert.equal(await page.locator(".wf-detail h3").innerText(), "选中区间详情");
	assert.equal(await page.locator(".wf-panel ol li").count(), 5);
	const extra = page.locator(".wf-technical");
	assert.equal(await extra.locator(".wf-copy").isVisible(), false);
	await extra.locator("summary").press("Enter");
	assert(await extra.locator(".wf-copy").isVisible());
	await extra.locator("summary").press("Enter");
	const category = page.locator(".wf-event-group").first();
	await category.locator("summary").press("Enter");
	await category.locator("li").first().waitFor();
	await category.locator("summary").press("Enter");
	const [milestones, totals] = await page.locator(".wf-detail-grid > .wf-panel").evaluateAll(panels => panels.map(panel => panel.getBoundingClientRect().top));
	assert.equal(milestones, totals);
	assert.equal(await page.locator(".wf-chart").count(), 0);
	await page.getByRole("button", { name: "概览", exact: true }).click();
	const fullRun = page.getByRole("button", {name:"显示全程"});
	const visibleRange = page.locator(".wf-axis");
	const originalRange = await visibleRange.innerText();
	assert(await fullRun.isDisabled());
	await page.locator(".wf-zoom").getByRole("button", {name:"放大", exact:true}).click();
	assert.notEqual(await visibleRange.innerText(), originalRange);
	await fullRun.click();
	assert.equal(await visibleRange.innerText(), originalRange);
	const tracks = page.locator(".wf-tracks");
	await tracks.getByRole("button", {name:"工具", exact:true}).click();
	assert.equal(await page.locator(".trace-span-model").count(), 0);
	assert.equal(await page.locator(".trace-span-tool").count(), 1);
	await tracks.getByRole("button", {name:"全部轨道"}).click();
	const modelRow = page.locator(".wf-row").filter({ has: page.locator(".trace-span-model") }).first();
	await modelRow.focus();
	await page.keyboard.press("Enter");
	assert.equal(await modelRow.getAttribute("aria-pressed"), "true");
	await page.locator(".wf-controls").getByRole("button", {name: "放大到工具"}).click();
	assert.match(await page.locator(".wf-detail").innerText(), /bash|read|write/);
	if (await fullRun.isEnabled()) await fullRun.click();
	await page.locator(".wf summary").first().click();
	await page.locator(".wf details[open] button").first().click();
	assert.match(await page.locator(".wf-detail").innerText(), /onEvent|snapshot_build|ws_send|ws_serialize/);
	const htmlEvent = page.waitForEvent("download");
	await page.getByRole("button", { name: "导出会话与 Trace HTML", exact: true }).click();
	const htmlDownload = await htmlEvent;
	const htmlPath = await htmlDownload.path();
	const html = readFileSync(htmlPath, "utf8");
	assert(!html.includes("fake-browser-secret"));
	assert(html.includes(escapedAttack));
	for (const raw of ["<script", "<iframe", "<img", "<meta http-equiv=\"refresh\"", 'href="javascript:']) assert(!html.includes(raw), `raw active markup: ${raw}`);
	assert(html.includes("Execution trace"));
	assert(html.includes('<div class="track"><i style='));
	const exportedPath = join(root, "export-security.html");
	copyFileSync(htmlPath, exportedPath);
	const exported = await browser.newPage();
	const externalRequests = [], dialogs = [], exportErrors = [];
	exported.on("request", request => { if (/^https?:/.test(request.url())) externalRequests.push(request.url()); });
	exported.on("dialog", dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
	exported.on("pageerror", error => exportErrors.push(error.message));
	await exported.goto(pathToFileURL(exportedPath).href);
	const exportedText = await exported.locator("body").textContent();
	assert(exportedText.includes(attack), `escaped attack remains visible as inert text: ${JSON.stringify(exportedText.slice(0, 1200))}`);
	assert.equal(await exported.locator("script, iframe, img, meta[http-equiv=refresh], a[href]").count(), 0);
	assert.equal(await exported.evaluate(() => globalThis.__traceExportExecuted), undefined);
	assert.deepEqual(externalRequests, []); assert.deepEqual(dialogs, []); assert.deepEqual(exportErrors, []);
	await exported.close();
	await page.locator(".trace-workbench").getByRole("button", { name: "关闭", exact: true }).click();
	const jsonEvent = page.waitForEvent("download");
	await send(page, "/trace-export json");
	const jsonDownload = await jsonEvent.catch(async error => { console.error("Trace JSON export page:", await page.locator("body").innerText()); throw error; });
	await page.locator(".trace-workbench").waitFor();
	const metadata = JSON.parse(readFileSync(await jsonDownload.path(), "utf8"));
	assert.equal(metadata.privacy.containsMessageContent, false);
	assert.equal(metadata.privacy.anonymous, false);
	assert(!JSON.stringify(metadata).includes("TRACE_DONE"));
	// Replay deterministic collector timestamps through the normal trace response listener.
	const base = metadata.runs[0];
	const requests = [[0, 1400], [1450, 4750]].map(([start, end], i) => ({
		requestId: "sample-" + i, model: "deepseek-v4.1-flash", turnIndex: i, status: "measured",
		hookStartMs: start, firstHeadersMs: start + 100, firstProviderEventMs: start + 200,
		firstVisibleDeltaMs: start + 201, messageEndMs: end, metrics: {},
	}));
	const sample = { ...base, runId: "sample", agentStartMs: 0, agentSettledMs: 4770, status: "measured", requests,
		tools: [{ toolCallId: "tool", toolName: "bash", startMs: 1405, endMs: 1413.9, status: "measured" }],
		hostSpans: [], aggregates: Object.fromEntries(Object.entries({ agent_active_wall_ms:4770, model_wall_union_ms:4700,
			tool_wall_union_ms:8.9, host_wall_union_ms:0, unclassified_wall_ms:61.1 }).map(([k,value])=>[k,{status:"measured",value}])) };
	const replay = run => page.evaluate(({metadata,run,conversationId}) => window.dispatchEvent(new CustomEvent("pi-trace-response", {
		detail:{open:true,conversationId,trace:{...metadata,runs:[run]}}
	})), {metadata,run,conversationId:base.conversationId});
	await replay({...sample, requests:[requests[0]], tools:[]});
	await page.locator(".wf-selection strong").filter({hasText:"Turn 0"}).waitFor();
	assert.equal(await tracks.getByRole("button", {name:"工具", exact:true}).count(), 0);
	await replay(sample);
	await page.locator(".wf-note").filter({hasText:"98.5%"}).waitFor();
	assert.match(await page.locator(".wf-selection option:checked").innerText(), /Turn 1/);
	await page.setViewportSize({width:390,height:844});
	await page.locator(".wf-controls").getByRole("button", {name:"放大到工具"}).click();
	assert.match(await page.locator(".wf-detail").innerText(), /8.90ms/);
	await replay({...sample, requests:requests.map(r=>({...r,firstHeadersMs:undefined})),
		tools:Array.from({length:20},(_,i)=>({...sample.tools[0],toolCallId:String(i)}))});
	await page.locator(".wf-note").filter({hasText:"观测不完整"}).waitFor();
	assert.equal(await page.locator(".trace-span-tool").count(),20);
	await page.setViewportSize({width:1440,height:960});

	await page.locator(".trace-workbench").getByRole("button", { name: "关闭", exact: true }).click();
	const requestsBeforeExports = modelRequests;
	const nativeHtmlEvent = page.waitForEvent("download");
	await send(page, "/export");
	const nativeHtmlDownload = await nativeHtmlEvent.catch(async error => { console.error("Native HTML export page:", await page.locator("body").innerText()); throw error; });
	const nativeHtml = readFileSync(await nativeHtmlDownload.path(), "utf8");
	assert(nativeHtmlDownload.suggestedFilename().endsWith(".html"));
	assert(nativeHtml.includes("<html"));
	assert(!nativeHtml.includes("pi-harness session export"));
	assert(!nativeHtml.includes("fake-browser-secret"));
	const nativePayload = Buffer.from(nativeHtml.match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/)[1], "base64").toString();
	assert(!nativePayload.includes("fake-browser-secret"));
	const nativePath = join(root, "native-redacted.html");
	copyFileSync(await nativeHtmlDownload.path(), nativePath);
	const nativePage = await browser.newPage();
	const nativeErrors = []; nativePage.on("pageerror", error => nativeErrors.push(error.message));
	await nativePage.goto(pathToFileURL(nativePath).href);
	await nativePage.getByText("TRACE_DONE", { exact: false }).first().waitFor();
	assert.deepEqual(nativeErrors, []);
	await nativePage.close();
	const nativeJsonlEvent = page.waitForEvent("download");
	await send(page, "/export jsonl");
	const nativeJsonlDownload = await nativeJsonlEvent;
	const nativeJsonl = readFileSync(await nativeJsonlDownload.path(), "utf8");
	assert(nativeJsonlDownload.suggestedFilename().endsWith(".jsonl"));
	assert(nativeJsonl.includes('"type":"message"'));
	assert(!nativeJsonl.includes("fake-browser-secret"));
	for (const line of nativeJsonl.trim().split("\n")) JSON.parse(line);
	await send(page, "/export ../outside");
	await page.locator(".notice").filter({ hasText: "仅支持受控下载" }).waitFor();
	assert.equal(modelRequests, requestsBeforeExports, "native and trace exports never call the model");
	await send(page, "/trace");
	await page.locator(".trace-workbench").waitFor();

	await restart();
	await reload(page, port);
	await openTrace(page);
	await page.locator(".trace-run-list > button").waitFor();
	assert.equal(await page.locator(".trace-run-list > button").count(), 1, "completed run survives a service restart");
	await page.locator(".trace-workbench").getByRole("button", { name: "关闭", exact: true }).click();
	await send(page, "/skill:handoff");
	await page.locator(".inputbox textarea").waitFor();
	// Wait for the successor's snapshot before opening its trace.
	await page.locator(".handoff-record").first().waitFor();
	await page.waitForFunction(() => !document.querySelector(".inputbox textarea")?.disabled);
	await send(page, "AFTER_HANDOFF");
	await page.locator(".msg-assistant").filter({ hasText: "HANDOFF_READ_COMPLETE" }).waitFor();
	await openTrace(page);
	const picker = page.getByRole("combobox", { name: "会话段" });
	await picker.waitFor();
	assert.equal(await picker.inputValue(), "");
	await page.locator(".trace-run-list > button").filter({ hasText: "1 工具" }).click();
	await page.locator(".trace-span-tool").first().waitFor();
	assert.match(await page.locator(".trace-workbench").innerText(), /read_handoff/);
	await picker.selectOption({ index: 0 });
	await page.locator(".trace-session-picker code").filter({ hasText: metadata.sessionId }).waitFor();
	await page.locator(".trace-run-list > button").filter({ hasText: "1 工具" }).click();
	await page.locator(".trace-span-tool").first().waitFor();
	const archiveEvent = page.waitForEvent("download");
	await page.getByRole("button", { name: "导出会话与 Trace HTML", exact: true }).click();
	const archivedHtml = readFileSync(await (await archiveEvent).path(), "utf8");
	assert(archivedHtml.includes(metadata.sessionId) && archivedHtml.includes(escapedAttack));
	const chainEvent = page.waitForEvent("download");
	await page.getByRole("button", { name: "导出全部会话段 JSON" }).click();
	const chainDownload = await chainEvent;
	assert(chainDownload.suggestedFilename().endsWith(".json"));
	const chain = JSON.parse(readFileSync(await chainDownload.path(), "utf8"));
	assert.deepEqual(chain.sessions.map(s => s.sessionId), [metadata.sessionId, chain.activeSessionId]);
	assert(chain.sessions[0].runs.some(run => run.tools.some(tool => tool.toolName === "bash")));
	assert(!JSON.stringify(chain).includes("fake-browser-secret"));
	const chainHtmlEvent = page.waitForEvent("download");
	await page.getByRole("button", { name: "导出全部会话段 HTML" }).click();
	const chainHtml = await chainHtmlEvent;
	assert(chainHtml.suggestedFilename().endsWith(".html"));
	const offlinePath = join(root, "trace-chain.html");
	await chainHtml.saveAs(offlinePath);
	const offlinePage = await browser.newPage();
	await offlinePage.goto(pathToFileURL(offlinePath).href);
	assert.equal(await offlinePage.locator("#segment-1 h2").textContent(), "Segment 1");
	assert.equal(await offlinePage.locator("#segment-2 h2").textContent(), "Segment 2 · Current");
	assert(await offlinePage.locator("#segment-1 .lane").count() > 0);
	assert((await offlinePage.locator("#segment-1 table").allTextContents()).join("").includes("bash"));
	assert.equal(await offlinePage.locator("script, iframe").count(), 0);
	assert(!readFileSync(offlinePath, "utf8").includes("fake-browser-secret"));
	await offlinePage.close();
	await picker.selectOption("");
	await page.waitForFunction(id => {
		const selected = document.querySelector(".trace-session-picker code")?.textContent;
		return selected && selected !== id;
	}, metadata.sessionId);
	const currentEvent = page.waitForEvent("download");
	await page.getByRole("button", { name: "导出会话与 Trace HTML", exact: true }).click();
	assert(!readFileSync(await (await currentEvent).path(), "utf8").includes(escapedAttack));
	await page.locator(".trace-workbench").getByRole("button", { name: "关闭", exact: true }).click();
	await send(page, "HOLD_TRACE");
	await page.locator(".msg-assistant").filter({ hasText: "Holding this run open." }).waitFor();
	const interrupted = new Promise(resolve => harness.child.once("close", resolve));
	harness.child.kill("SIGKILL");
	await interrupted;
	await restart();
	await reload(page, port);
	await openTrace(page);
	await page.locator(".trace-status.status-interrupted").first().waitFor();
	const filesBefore = readdirSync(join(data, "traces")).filter(name => name.endsWith(".jsonl")).length;
	await page.locator(".trace-workbench").getByRole("button", { name: "关闭", exact: true }).click();

	await restart({ PI_TASK_TIMINGS: "off" });
	await reload(page, port);
	await send(page, "/new");
	await page.waitForFunction(() => { const input = document.querySelector(".inputbox textarea"); return input && !input.disabled && input.value === ""; });
	await send(page, "Run the trace tool fixture with collection disabled.");
	await page.locator(".msg-assistant").filter({ hasText: "TRACE_DONE" }).waitFor();
	await openTrace(page);
	await page.getByText("当前会话还没有 Trace。发送一条消息后会自动记录。", { exact: true }).waitFor();
	const filesAfter = readdirSync(join(data, "traces")).filter(name => name.endsWith(".jsonl")).length;
	assert.equal(filesAfter, filesBefore, "disabled collection creates no new trace file");
	assert.deepEqual(errors, []);
	assert.equal(fixtureError, undefined);
	console.log("PASS trace browser: real SDK/model/tool spans, topbar and slash commands, safe HTML/JSON downloads, restart/interrupted recovery, opt-out");
} catch (error) {
	console.error("Trace fixture error:", fixtureError, "Harness:", harness?.logs);
	throw error;
} finally {
	await browser?.close(); await harness?.stop(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
	rmSync(root, { recursive: true, force: true });
}
