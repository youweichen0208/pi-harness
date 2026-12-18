// Issue #10. One browser context shares localStorage. Each tab must still
// own its session and keep the other tab's in-flight work untouched.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ProjectWorkspaceStore } from "../dist/server/project-workspaces.js";
import { offlineCase } from "./lib/pi-suite.mjs";
import { observeWorkbench, textOf } from "./lib/pi-workbench.mjs";

const clientId = page => page.evaluate(() => sessionStorage.getItem("pi-web-client-id"));
const active = (page, path) => page.locator(".project-item.active[title=" + JSON.stringify(path) + "]").waitFor();

await offlineCase("tab-isolation", async c => {
	const other = join(c.home, "other-work");
	await mkdir(other);
	const catalog = new ProjectWorkspaceStore(join(c.data, "project-workspaces.json"));
	const { workspaceId: id } = catalog.apply(0, { kind: "create", name: "Work" });
	catalog.apply(1, { kind: "add", id, path: c.cwd });
	catalog.apply(2, { kind: "add", id, path: other });

	const held = Promise.withResolvers();
	c.reply = async body => {
		const text = JSON.stringify(body.messages);
		if (text.includes("First question")) {
			assert(!text.includes("Second question"));
			await held.promise;
			return "First reply";
		}
		assert(text.includes("Second question") && !text.includes("First question"));
		return "Second reply";
	};
	const first = await c.start(), a = c.browser.page;
	const b = await a.context().newPage();
	const second = observeWorkbench({ check: c.check });
	b.on("pageerror", second.fail);
	b.on("websocket", socket => {
		if (new URL(socket.url()).pathname === "/ws") socket.on("framereceived", frame => second.receive(frame.payload));
	});
	await b.goto(c.url);
	await second.ready(c.model);
	await Promise.all([active(a, c.cwd), active(b, c.cwd)]);
	const aId = await clientId(a), bId = await clientId(b);
	assert(aId && bId && aId !== bId);
	assert.equal(first.state.clientId, aId);
	assert.equal(second.state.clientId, bId);
	const original = first.id;
	const answer = first.turn("First question", { browser: c.browser, timeout: 80000 });
	answer.catch(() => {});
	try {
		await first.wait(() => first.state.isStreaming && c.requests.length === 1, "held first turn");
		await b.locator(".project-item[title=" + JSON.stringify(other) + "]").click();
		await active(b, other);
		await second.wait(() => second.state.cwd === other && second.state.runtime?.ready, "second project binding");
		const input = b.locator(".inputbar textarea");
		await input.fill("Second question");
		await input.press("Enter");
		await second.wait(() => second.messages.some(m => m.role === "assistant" && textOf(m) === "Second reply") &&
			!second.state.isStreaming && second.activity.events.some(e => e.name === "agent_settled"), "second turn settled");
		assert.equal(first.id, original);
		assert.equal(first.state.cwd, c.cwd);
		assert(first.state.isStreaming);
		assert(!JSON.stringify(first.messages).includes("Second"));
		assert(!JSON.stringify(second.messages).includes("First"));
	} finally {
		held.resolve();
	}
	assert.equal(await answer, "First reply");
	const otherConversation = second.id;
	await b.reload();
	await active(b, other);
	await b.locator(".msg-assistant .msg-text").filter({ hasText: "Second reply" }).waitFor();
	assert.equal(await clientId(b), bId);
	assert.equal(second.id, otherConversation);
	await a.reload();
	await active(a, c.cwd);
	await a.locator(".msg-assistant .msg-text").filter({ hasText: "First reply" }).waitFor();
	assert.equal(await clientId(a), aId);
	assert.equal(first.id, original);
	assert.equal(c.requests.length, 2);
	c.evidence.push("same-origin tab isolation during a live turn, workspace switching, reload and no replay");
}, { browser: true });
