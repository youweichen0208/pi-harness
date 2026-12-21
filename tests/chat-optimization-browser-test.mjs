import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";
import { expandWork, openTool } from "./lib/chat-actions.mjs";

await withSnapshotBrowser([["web", 1440, "zh"], ["web", 1440, "en"]], async ({ page, base, lang, emit, snapshot }) => {
	const root = base.cwd;
	const command=`cd ${root} && export PATH="/opt/bin:$PATH" && MODE=test pytest -q --require-postgres`;
	const at=Date.now();
	const user={id:'u',role:'user',timestamp:at,content:[{type:'text',text:'Implement the readiness contract and verify it.'}]};
	const prose='One failure — expected, since I changed the readiness contract. Let me fix that test.';
	const text=(id,body)=>({id,role:'assistant',timestamp:at+1000,content:[{type:'text',text:body}]});
	const call=(id,cmd)=>({id:'a-'+id,role:'assistant',timestamp:at+2000,content:[{type:'toolCall',id,name:'bash',argumentsText:JSON.stringify({command:cmd})}]});
	const result=id=>({id:'r-'+id,role:'toolResult',toolName:'bash',toolCallId:id,durationMs:1500,content:[{type:'text',text:'12 passed'}]});
	const messages=[user,text('intro','Confirmed. Let me implement the degraded state.'),call('single',command),result('single'),text('prose',prose),
		call('first','grep -rn readiness services/alpha-engine'),result('first'),call('live','pytest -q --require-postgres --tb=short')];
	snapshot({ messages, isStreaming: true });
	const status = running => emit({ type: "tool_status", conversationId: base.conversationId, toolCallId: "live", toolName: "bash", isError: false, running });
	status(true);
	const single = page.locator('.execution-tool[data-tool-call-id="single"]');
	await single.waitFor();
	const commands = single.locator('xpath=ancestor::section[contains(@class,"execution")]');
	assert.equal(await commands.locator(".execution-summary").count(), 0);
	// Strip setup from the scan line and preserve the exact request in the detail.
	const caption = single.locator(".execution-command");
	assert.equal(await caption.innerText(), "pytest -q --require-postgres");
	assert.equal(await caption.getAttribute("title"), command);
	assert.equal(await page.locator(".time-gap").count(), 1);
	assert.equal(await page.locator(".msg-time:visible, .reply-actions time:visible").count(), 0);
	assert.equal(await page.getByText(prose, { exact: true }).count(), 1);
	await openTool(page, "single");
	assert.equal(await single.locator(".execution-input .read-code-line code").textContent(), command);
	assert.match(await single.locator(".execution-output").innerText(), /12 passed/);
	await single.locator(".execution-disclosure").click();
	const live = page.locator('.execution-tool[data-tool-call-id="live"]');
	await live.and(page.locator('[data-tool-state="running"]')).waitFor();
	assert.equal(await live.locator(".execution-verb").innerText(), "Running");
	assert.equal(await commands.evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
	for (const appearance of ["light", "dark"]) {
		await page.evaluate(value => document.documentElement.dataset.appearance = value, appearance);
		assert.equal(await live.count(), 1);
	}
	await page.setViewportSize({ width: 390, height: 900 });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	status(false);
	snapshot({ messages: [...messages, result('live')] });
	await page.locator(".execution-head > .execution-summary[aria-expanded=false]").first().waitFor();
	await expandWork(page);
	await live.and(page.locator('[data-tool-state="success"]')).waitFor();
	assert.equal(await page.locator('.execution-tool[data-tool-state="running"]').count(), 0);
});
console.log("PASS command prefix, time gap, unique prose, lifecycle, themes and mobile");
