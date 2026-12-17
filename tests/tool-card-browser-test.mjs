/** Generic native tool and ACP disclosure regression (#45). */
import assert from "node:assert/strict";
import { captureClipboard, openTool } from "./lib/chat-actions.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser([["web", 1400, "zh"]], async ({ page, snapshot, emit, base }) => {
	const clipboard = await captureClipboard(page);
	const args = JSON.stringify({ domainId: 7706, kanbanId: 6393, sn: "WIKI2023042300368" });
	const name = "intranet_wiki_tree";
	await page.route("**/api/tool-output-list?*", route => route.fulfill({ json: [{ id: "default", name: "tree.txt", default: true }] }));
	await page.route("**/api/tool-output?*", route => route.fulfill({ body: "Complete output", contentType: "text/plain", headers: { "content-disposition": 'attachment; filename="tree.txt"' } }));
	snapshot({ messages: [
		{ id: "a", role: "assistant", timestamp: 1, content: [
			{ type: "text", text: "这个页面是目录节点，需要查看它的子页面。" },
			{ type: "toolCall", id: "tree", name, argumentsText: args },
		] },
		{ id: "r", role: "toolResult", toolCallId: "tree", toolName: name, content: [], timestamp: 2, toolOutputUrl: "/api/tool-output?call=tree" },
	] });
	const card = await openTool(page, "tree");
	assert.equal(await card.locator(".execution-parameter-title span").innerText(), "Parameters");
	assert.deepEqual(await card.locator("dt").allTextContents(), ["domainId", "kanbanId", "sn"]);
	assert.deepEqual(await card.locator("dd").allTextContents(), ["7706", "6393", "WIKI2023042300368"]);
	assert.equal(await card.locator(".execution-verb").textContent(), name);
	assert.equal(await card.locator(".execution-output pre").count(), 0, "no empty output box");
	assert.match(await card.locator(".execution-output").innerText(), /完整结果可下载/);
	await card.getByRole("button", { name: "复制参数", exact: true }).click();
	assert.equal(await clipboard(), args);
	const downloaded = page.waitForEvent("download");
	await card.getByRole("button", { name: "下载完整输出", exact: true }).click();
	assert.equal((await downloaded).suggestedFilename(), "tree.txt");
	const toggle = card.locator(".execution-disclosure");
	await toggle.click();
	assert.equal(await card.locator(".execution-details").count(), 0);
	await toggle.press("Enter");
	await card.locator(".execution-details").waitFor();
	await card.locator(".execution-zoom").click();
	await page.getByRole("dialog").getByText("WIKI2023042300368").waitFor();
	await page.keyboard.press("Escape");
	await page.getByRole("dialog").waitFor({ state: "hidden" });
	for (const width of [1400, 390]) {
		await page.setViewportSize({ width, height: 844 });
		for (const theme of ["light", "dark"]) {
			await page.evaluate(theme => document.documentElement.dataset.appearance = theme, theme);
			const layout = await card.evaluate(el => {
				const panel = getComputedStyle(el.querySelector(".execution-details"));
				return { fits: el.scrollWidth <= el.clientWidth + 1, readable: panel.color !== panel.backgroundColor };
			});
			assert.deepEqual(layout, { fits: true, readable: true }, theme + " at " + width);
		}
	}

	// ACP delegates share the same flat rows. Failures open immediately.
	for (const state of ["success", "failed", "running"]) {
		const id = "acp-" + state;
		const name = "acp_delegate";
		const args = '{"task":"Inspect the project"}';
		const messages = [{ id, role: "assistant", timestamp: 3, content: [{ type: "toolCall", id, name, argumentsText: args }] }];
		if (state !== "running") messages.push({ id: id + "-result", role: "toolResult", toolCallId: id, toolName: name, content: [
			{ type: "text", text: state === "failed" ? "Delegate failed" : "Delegate completed" },
		], isError: state === "failed", timestamp: 4 });
		snapshot({ messages, isStreaming: state === "running" });
		if (state === "running") emit({ type: "tool_status", conversationId: base.conversationId, toolCallId: id, toolName: name, running: true, isError: false });
		const delegate = page.locator('.execution-tool[data-tool-state="' + state + '"][data-tool-call-id="' + id + '"]');
		await delegate.waitFor();
		assert.equal(await delegate.locator(".execution-details").count(), state === "failed" ? 1 : 0, state + " disclosure");
		assert.equal(await delegate.evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
		assert.equal(await delegate.locator(".execution-line-head .copy-btn").count(), 0, "actions stay inside details");
		assert.match(await delegate.locator(".execution-disclosure").innerText(), /Inspect the project/);
		if (state === "failed") assert.match(await delegate.locator(".execution-output[data-failed]").innerText(), /Delegate failed/);
		else await delegate.locator(".execution-disclosure").press("Enter");
		await delegate.getByRole("button", { name: "复制参数", exact: true }).click();
		assert.equal(await clipboard(), args);
		await delegate.locator(".execution-disclosure").click();
		assert.equal(await delegate.locator(".execution-details").count(), 0);
	}
});
console.log("PASS generic tool parameters, ACP status, keyboard, copy, download, zoom, dark and mobile layouts");
