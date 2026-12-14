/** Model-free regression for empty reasoning rows and DSML suffixes in the real renderer. */
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { expandWork } from "./lib/chat-actions.mjs";

const previousReminder = '你上一条回复里的工具调用是以普通文本输出的，没有被执行。请通过工具调用（不要写成文本）重新发起它，然后继续完成任务。';
const suffix = '</｜DSML｜parameter> </invoke> </｜DSML｜tool_calls>';
const text = (id, body, role = 'assistant') => ({ id, role, content: [{ type: 'text', text: body }] });

await withSnapshotBrowser([["web", 1440, "zh"]], async ({ page, snapshot, base, sent }) => {
	let messages = [text('question', '检查配置。', 'user'), ...Array.from({ length: 6 }, (_, i) => [
		{ id: `call-${i}`, role: 'assistant', content: [{ type: 'toolCall', id: `tool-${i}`, name: 'bash', argumentsText: JSON.stringify({ command: `sed -n '1,10p' profiles-${i}.py` }) }] },
		{ id: `result-${i}`, role: 'toolResult', toolCallId: `tool-${i}`, toolName: 'bash', content: [{ type: 'text', text: 'file contents' }] },
		text(`empty-${i}`, '</think>\n</think>'),
	]).flat(), text('suffix', suffix), text('answer', `检查完成。\n${suffix}`)];
	let streaming = null;
	const send = () => snapshot({ messages, streamingMessage: streaming, isStreaming: !!streaming });
	send();
	await page.locator('.msg-text', { hasText: '检查完成。' }).waitFor();
	assert.equal(await page.locator('.model-extra').count(), 0);
	assert.equal(await page.locator('.msg[data-msg-id^="empty-"]').count(), 0);
	assert.equal(await page.locator('.execution-summary').count(), 1);
	await expandWork(page);
	assert.equal(await page.locator('.execution-tool[data-tool-name="bash"]').count(), 6);
	assert(!(await page.locator('.messages').innerText()).includes('DSML'));
	// Meaningful reasoning remains inspectable, and user/code examples are not filtered.
	messages = [...messages, text('reasoning', '检查实现</think>\n结果正确'), text('code', `\`\`\`xml\n${suffix}\n</think>\n\`\`\``), text('user-code', '`</think>`', 'user')]; send();
	await page.locator('.model-extra').waitFor();
	assert.equal(await page.locator('.model-extra').count(), 1);
	await page.locator('.model-extra summary').click();
	assert.equal(await page.locator('.model-extra .execution-reasoning').textContent(), '检查实现</think>');
	assert.match(await page.locator('.msg[data-msg-id="code"] pre').textContent(), /DSML/);
	assert.equal(await page.locator('.msg[data-msg-id="user-code"] code').textContent(), '</think>');
	// Streaming text takes the same guard path as saved messages.
	streaming = text('live', `流式结果\n${suffix}`); send();
	await page.locator('.msg-text', { hasText: '流式结果' }).waitFor();
	assert.equal(await page.locator('.msg-text', { hasText: '流式结果' }).textContent(), '流式结果');
	const instruction = '<invoke name="edit"> <parameter name="path">fixture.py</parameter> <parameter name="edits">[{"oldText":"default","newText":"multi"}]</parameter> </invoke>';
	streaming = null;
	messages = [...messages, { ...text('unexecuted', `让我写扩展。</think>\n${instruction}`), model: 'DeepSeek V4 Pro' }, { ...text('normal-user', previousReminder, 'user'), timestamp: Date.now() }, text('empty-system', '  ', 'system')];
	streaming = text('retry-live', ''); send();
	// A real user may write the exact text an older SDK once injected. OMP
	// owns the role. Do not hide this question or claim an automated retry.
	await page.locator('.msg[data-msg-id="normal-user"]').waitFor();
	await page.locator('.waiting-indicator').waitFor();
	assert.equal(await page.locator('.msg[data-msg-id="empty-system"]').count(), 0);
	assert.equal(await page.locator('.qn-tag[title*="你上一条回复"]').count(), 1);
	assert.equal(await page.locator('.msg[data-msg-id="unexecuted"] .model-extra').count(), 0);
	assert.equal(await page.locator('.composer-action.stop').count(), 1);
	streaming = null;
	messages.push({ ...text('still-no-tool', '我会继续处理。'), model: 'DeepSeek V4 Pro' }); send();
	await page.locator('.unexecuted-tool').waitFor();
	assert.equal(await page.locator('.unexecuted-tool').count(), 1);
	assert.match(await page.locator('.unexecuted-tool').innerText(), /工具调用未执行/);
	assert.doesNotMatch(await page.locator('.unexecuted-tool').innerText(), /自动提醒/);
	assert.equal(await page.locator('.tool-reminder-event').count(), 0);
	assert.equal(await page.locator('.tool-recovery-actions select').count(), 0);
	await page.locator('.tool-recovery-raw').click();
	assert.equal(await page.locator('.unexecuted-tool pre').first().textContent(), instruction);
	assert.equal(await page.locator('.unexecuted-tool pre').count(), 1);
	assert.match(await page.locator('.msg[data-msg-id="still-no-tool"]').innerText(), /我会继续处理/);
	// This is a display-only notice. Opening it cannot replay a request.
	assert.equal(await page.locator('.tool-recovery-primary').count(), 0);
	assert.equal(sent.filter(m => m.type === 'prompt').length, 0);
	for (const width of [390, 900, 1440]) {
		await page.setViewportSize({ width, height: 900 });
		await page.locator('.unexecuted-tool').scrollIntoViewIfNeeded();
		assert(await page.locator('.unexecuted-tool').evaluate(el => { const r = el.getBoundingClientRect(); return el.scrollWidth <= el.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth; }), `card exceeds viewport at ${width}`);
	}
	await page.evaluate(() => document.documentElement.dataset.appearance = 'dark');
	// A later tool call belongs to its own turn and leaves the earlier message intact.
	const failedMessages = [...messages];
	messages.push({ id: 'actual-call', role: 'assistant', content: [{ type: 'toolCall', id: 'actual-tool', name: 'read', argumentsText: '{"path":"README.md"}' }] }, text('recovered', '完成。')); send();
	await page.locator('.msg[data-msg-id="recovered"]').waitFor();
	assert.equal(await page.locator('.unexecuted-tool').count(), 1);
	messages = failedMessages;
	messages.push(text('user-instruction', instruction, 'user'), text('example-instruction', `\`\`\`xml\n${instruction}\n\`\`\``)); send();
	await page.locator('.msg[data-msg-id="example-instruction"] pre').waitFor();
	assert.equal(await page.locator('.unexecuted-tool').count(), 1);
	assert.equal(await page.locator('.tool-recovery-primary').count(), 0);
	assert.equal(sent.filter(m => m.type === 'prompt').length, 0);
	messages.push(text('diagram', '```mermaid\nflowchart LR\n A[Question] --> B[Answer]\n```')); send();
	await page.locator('.mermaid-svg svg').waitFor();
	const darkDiagram = await page.locator('.mermaid-svg').innerHTML();
	await page.evaluate(() => document.documentElement.dataset.appearance = 'light');
	await page.waitForFunction(previous => document.querySelector('.mermaid-svg')?.innerHTML !== previous && !!document.querySelector('.mermaid-svg svg'), darkDiagram);
	assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase()), '#008ac4');
	// Short conversations and zero usage must not display empty controls.
	messages = [text('tiny', '你好', 'user'), text('tiny-answer', '你好。')];
	base.stats = { ...base.stats, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, contextUsage: { percent: 0, tokens: 0, contextWindow: 64000 } }; send();
	await page.locator('.msg[data-msg-id="tiny-answer"]').waitFor();
	await page.locator('.messages').evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
	assert.equal(await page.locator('.scroll-bottom').count(), 0);
	assert.equal(await page.locator('.usage-trigger').count(), 0);
});
console.log("PASS empty fragments, DSML, text, code, streaming, no replay, themes and Mermaid");
