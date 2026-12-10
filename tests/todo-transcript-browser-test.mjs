import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage();
	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "Work on the list" }] }];
	let socket, base, live = null;
	const send = () => socket.send(JSON.stringify({ type: "snapshot", state: { ...base, piConfigured: true, messages, streamingMessage: live, isStreaming: !!live } }));
	const append = (id, taskId, completed) => {
		const call = { id, role: "assistant", content: [{ type: "toolCall", id, name: "engineering_todo", argumentsText: JSON.stringify({ action: "update", taskId }) }] };
		const items = Array.from({ length: 4 }, (_, i) => ({ id: String(i), title: id + "-" + i, status: i < completed ? "completed" : "pending" }));
		messages.push(call, { id: id + "-r", role: "toolResult", toolName: "engineering_todo", toolCallId: id, content: [{ type: "text", text: JSON.stringify({ taskId, items }) }] });
	};
	append("first", "A", 1);
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(w => upstream.send(w));
		upstream.onMessage(w => {
			const m = JSON.parse(String(w));
			if (m.type === "snapshot" || m.type === "snapshot_delta") { base = { ...base, ...m.state }; send(); }
			else route.send(w);
		});
	});
	await page.goto(`${fixture.base}/?token=${fixture.token}`);
	const rows = page.locator(".todo-tool-row"), button = rows.first().getByRole("button").first();
	await button.waitFor();
	assert.equal(await button.getAttribute("aria-expanded"), "false");
	await button.evaluate(el => { window.firstTodoButton = el; });
	await button.click();
	live = { id: "second", role: "assistant", content: [{ type: "toolCall", id: "second", name: "engineering_todo", argumentsText: '{"action":"update","taskId":"A"}' }] };
	send();
	for (const [id, count] of [["second", 2], ["third", 3], ["fourth", 4]]) {
		live = null; append(id, "A", count); send();
		await rows.locator(".todo-progress").filter({ hasText: count + "/4" }).waitFor();
		assert.equal(await rows.count(), 1);
		assert(await button.evaluate(el => el === window.firstTodoButton));
		assert.equal(await rows.locator(".task-outcomes li").count(), 4);
		assert.match(await rows.locator(".task-outcomes").innerText(), new RegExp(id + "-0"));
	}
	append("other", "B", 1);
	messages.push({ id: "next", role: "user", content: [{ type: "text", text: "Resume" }] });
	append("resume", "B", 2); send();
	await rows.nth(2).waitFor();
	assert.equal(await rows.count(), 3);
	console.log("PASS Todo progress updates in place and keeps request and list boundaries");
} finally { await browser?.close(); await fixture.stop(); }
