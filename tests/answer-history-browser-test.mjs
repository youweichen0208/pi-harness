import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openTool } from "./lib/chat-actions.mjs";

await withSnapshotBrowser([["web", 1440, "zh"]], async ({ page, snapshot }) => {
	const stamp = Date.now();
	const messages = Array.from({ length: 4 }, (_, i) => [
		{ id: `u${i}`, role: 'user', timestamp: stamp + i * 1000, content: [{ type: 'text', text: `Q${i * 2 + 1} 采集器故障：现在检查日志并修复\nQ${i * 2 + 2} 本轮目标：(a) 验证真实闭环\n\n补充说明：保持原有部署。` }] },
		{ id: `a${i}`, role: 'assistant', model: 'test-model', timestamp: stamp + i * 1000 + 100, content: [{ type: 'text', text: `Confirmed. 第 ${i + 1} 轮回复完整正文。\n\n1. 检查日志，定位 **根本原因**。\n2. 验证修复结果，检查 \`metadata.json\`。` }] },
	]).flat();
	messages.splice(7, 0,
		{ id: 'tool', role: 'assistant', model: 'test-model', timestamp: stamp + 3050, content: [{ type: 'toolCall', id: 'read1', name: 'read', argumentsText: '{"path":"metadata.json"}' }] },
		{ id: 'result', role: 'toolResult', toolCallId: 'read1', toolName: 'read', timestamp: stamp + 3060, isError: false, content: [{ type: 'text', text: '{}' }] });
	snapshot({ messages });
	await page.locator('.answer-summary').first().waitFor();
	// History is always expanded: every round renders, and the "expand older
	// rounds" control no longer exists. Four rounds → 4 summary blocks, each
	// carrying the 2 questions answered that round.
	assert.equal(await page.locator('.answer-summary').count(), 4);
	assert.equal(await page.locator('.answer-summary-item').count(), 8);
	assert.equal(await page.locator('.answer-history-expand').count(), 0);
	await page.locator('[data-tool-call-id=read1]').waitFor();
	assert.equal(await page.locator('.execution-summary').count(), 0);
	// Every round is present as its own assistant message (4 replies + the tool
	// call message), all mounted without any click.
	assert.equal(await page.locator('.msg-assistant').count(), 5);
	await page.locator('.messages').evaluate(el => el.scrollTop = 0);
	// Oldest round is rendered from the start, with its original user prompt.
	assert.match(await page.locator('.msg-user').first().textContent(), /补充说明：保持原有部署/);
	await page.keyboard.press('ControlOrMeta+f');
	await page.locator('.search-bar input').fill('第 1 轮回复完整正文');
	await page.locator('.msg-assistant[data-msg-id="a0"]').waitFor();
	assert.equal(await page.locator('.answer-summary').count(), 4, 'oldest group renders without unfolding');
	await page.keyboard.press('Escape');
	await page.evaluate(() => document.documentElement.setAttribute('data-appearance', 'dark'));
	const read = await openTool(page, "read1");
	assert.match(await read.locator(".execution-output").innerText(), /\{\}/);
	assert.equal(await page.locator(".reply-actions time[title*='test-model']").count(), 4);
	await page.setViewportSize({ width: 390, height: 844 });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
});
console.log("PASS questionnaire history, complete replies, model timestamps, tool details, search, dark and mobile");
