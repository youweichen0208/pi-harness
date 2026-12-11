import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	const text = text => ({ type: "text", text });
	const message = (id, role, ...content) => ({ id, role, content });
	const tool = (id, name) => ({ type: "toolCall", id, name, argumentsText: "{}" });
	const messages = [
		message("u1", "user", text("Inspect")),
		message("a1", "assistant", text("Looking"), { ...tool("one", "tool_search"), argumentsText: JSON.stringify({ query: "spawn subagent parallel agent run task in background", limit: 10 }) }),
		{ ...message("r1", "toolResult", text("No matching tools found.")), toolCallId: "one", toolName: "tool_search", toolOutputUrl: "/api/tool-output?toolCallId=one", durationMs: 120 },
		message("a2", "assistant", tool("two", "find")),
		{ ...message("r2", "toolResult", text("permission denied")), toolCallId: "two", durationMs: 310, isError: true },
		message("cmd", "assistant", { ...tool("three", "bash"), argumentsText: '{"command":"pwd"}' }),
		{ ...message("r3", "toolResult", text("/workspace")), toolCallId: "three", durationMs: 120 },
		message("edit", "assistant", { ...tool("edit-file", "edit"), argumentsText: '{"path":"src/app.ts","oldText":"old","newText":"new"}' }),
		{ ...message("r4", "toolResult", text("Updated")), toolCallId: "edit-file", details: { diff: "-1 old\n+1 new" } },
		message("todo", "assistant", { ...tool("todos", "engineering_todo"), argumentsText: '{"action":"get"}' }),
		{ ...message("r5", "toolResult", text("null")), toolCallId: "todos" },
		message("a3", "assistant", text("Intermediate"), text("First conclusion")),
		message("u2", "user", text("Next")),
		message("a4", "assistant", text("Second conclusion")),
	];
	let running = true;
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		const upstream = route.connectToServer();
		route.onMessage(wire => upstream.send(wire));
		let base;
		upstream.onMessage(wire => {
			const event = JSON.parse(String(wire));
			if (!["snapshot", "snapshot_delta"].includes(event.type)) return route.send(wire);
			base = { ...base, ...event.state };
			route.send(JSON.stringify({ type: "snapshot", state: { ...base, piConfigured: true, messages, isStreaming: running, streamingMessage: null } }));
		});
	});
	await page.goto(`${fixture.base}/?token=${fixture.token}`);
	const conclusions = page.locator(".trace-conclusion .msg-text");
	await conclusions.first().waitFor();
	assert.deepEqual(await conclusions.allInnerTexts(), ["First conclusion"]);
	const header = page.locator(".trace-card-group > button");
	assert.match(await header.innerText(), /430ms/);
	assert.match(await header.innerText(), /1 项失败/);
	assert.match(await header.innerText(), /1 项空结果/);
	const search = page.locator(".generic-tool[data-tool-call-id=one]");
	assert.match(await search.locator(".search-query-preview").innerText(), /spawn subagent/);
	assert.equal(await search.locator(".trace-meta").innerText(), "120ms");
	assert.equal(await search.locator(".trace-badge").innerText(), "0 条结果");
	await search.locator(".change-card-toggle").click();
	assert.equal(await search.locator(".toolcall-output pre").count(), 0);
	assert.match(await search.locator(".search-no-hits").innerText(), /No matching tools found/);
	assert.equal(await search.locator(".search-tool-args small").innerText(), "limit: 10");
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await search.getByRole("button", { name: "复制查询词" }).click();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "spawn subagent parallel agent run task in background");
	await search.getByRole("button", { name: "复制搜索结果" }).click();
	assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "No matching tools found.");
	assert.match(await page.locator(".generic-tool[data-tool-call-id=two] .toolcall-status").innerText(), /Failed/);
	const commandGroup = page.locator(".process-group").filter({ has: page.locator("[data-tool-call-id=three]") });
	assert.equal((await commandGroup.locator(".process-group-head").innerText()).trim(), "运行了命令");
	await commandGroup.locator(".process-group-head").click();
	assert.equal(await commandGroup.locator(".command-duration").innerText(), "120ms");
	await commandGroup.locator(".bash-row-head").click();
	for (const width of [1280, 375]) {
		await page.setViewportSize({ width, height: 900 });
		for (const row of [search, commandGroup.locator("..")]) {
			assert.deepEqual(await row.evaluate(el => ["::before", "::after"].map(pseudo =>
				getComputedStyle(el, pseudo).content)), ["none", "none"]);
		}
		const editCard = page.locator('[data-tool-call-id="edit-file"]');
		const commandIcon = await commandGroup.locator(".process-group-icon svg").boundingBox();
		const cardBox = await editCard.boundingBox();
		const markerBox = await editCard.locator(".changes-line.add").first().boundingBox();
		assert.equal(cardBox.x, commandIcon.x, `Expanded card left edge at ${width}px`);
		assert.equal(markerBox.x, commandIcon.x + 1, "Change marker sits inside the card border");
		const offsets = await editCard.evaluate(card => {
			const rect = selector => card.querySelector(selector).getBoundingClientRect();
			const icon = rect(".change-state");
			const number = card.querySelector(".changes-line-number");
			const digits = document.createRange();
			digits.selectNodeContents(number);
			const label = digits.getBoundingClientRect();
			return [
				label.left + label.width / 2 - icon.left - icon.width / 2,
				rect(".changes-line code").left - rect(".change-verb").left,
			];
		});
		assert(offsets.every(offset => Math.abs(offset) < 1), `Inline diff alignment at ${width}px: ${offsets}`);
		const section = page.locator(".trace-conclusion").first();
		assert.deepEqual(await section.evaluate(el => {
			const style = getComputedStyle(el);
			const label = el.querySelector("small").getBoundingClientRect();
			const body = el.querySelector(".msg-text").getBoundingClientRect();
			return [style.borderInlineStartWidth, style.paddingInlineStart, label.left - body.left];
		}), ["0px", "0px", 0]);
		for (const selector of [".bash-shell-heading", "[data-tool-call-id=edit-file] > .tool-card-head", "[data-tool-call-id=todos] > .tool-card-head"]) {
			const dimensions = await page.locator(selector).evaluate(el => {
				const style = getComputedStyle(el);
				return [el.getBoundingClientRect().height, style.paddingLeft, style.paddingRight];
			});
			assert.deepEqual(dimensions, [36, "12px", "12px"], selector);
		}
	}
	running = false;
	await page.reload();
	await conclusions.nth(1).waitFor();
	assert.deepEqual(await conclusions.allInnerTexts(), ["First conclusion", "Second conclusion"]);
	const hits = Array.from({ length: 6 }, (_, i) => `- fixture_${i}: Description ${i}`).join("\n");
	messages[2].content = [text("Loaded 6 tools. They are available from your next call:\n" + hits)];
	messages[2].durationMs = 99900;
	const report = messages.at(-1);
	report.content = [text("范围包括 `src/app.ts`。我没找到可用的子代理工具，两条轴都在本上下文里做。\n\n" +
		Array.from({length: 100}, (_, i) => `PASS: case ${i}`).join("\n\n"))];
	await page.route("**/api/tool-search-schema?**", route => route.fulfill({json:{type:"object",properties:{path:{type:"string"}}}}));
	await page.reload();
	await page.locator(".report-context-note").waitFor();
	assert.match(await page.locator(".report-context-note").innerText(), /^我没找到/);
	assert.equal(await page.locator(".report-context-note code, .report-context-note pre").count(), 0);
	const history = page.locator(".messages.normal-chat-tools");
	await page.setViewportSize({width:1280,height:750});
	await history.evaluate(el => {
		el.dispatchEvent(new WheelEvent("wheel", { deltaY: -600, bubbles: true }));
		el.scrollTop = 0;
	});
	await page.locator(".scroll-bottom").waitFor();
	await page.locator(".scroll-bottom").click();
	await page.locator(".scroll-bottom").waitFor({state:"detached"});
	if (await header.getAttribute("aria-expanded") !== "true") await header.click();
	assert.equal(await search.locator(".trace-duration-slow").innerText(), "Slow · 99.9s");
	assert.match(await search.locator(".trace-badge").innerText(), /6/);
	await search.locator(".change-card-toggle").click();
	assert.equal(await search.locator(".search-tool-results li").count(), 5);
	await search.getByRole("button", {name:"再显示 1 个工具"}).click();
	assert.equal(await search.locator(".search-tool-results li").count(), 6);
	await search.locator(".search-tool-results summary").first().click();
	await search.locator(".search-tool-results pre").first().waitFor();
	assert.match(await search.locator(".search-tool-results pre").innerText(), /"path"/);
	for (const [width,appearance] of [[375,"light"],[900,"dark"]]) {
		await page.setViewportSize({width,height:700});
		await page.evaluate(mode => { document.documentElement.dataset.appearance = mode; document.documentElement.dataset.theme = mode === "dark" ? "graphite" : "warm"; },appearance);
		assert(await search.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	}
	console.log("PASS conclusion boundaries, search grouping, duration, failures, and empty results");
} finally {
	await browser?.close();
	await fixture.stop();
}
