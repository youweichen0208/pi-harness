import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
import { seedHistory } from "./lib/pi-history-fixture.mjs";
/** Switching projects must also change the owner of every new-chat entry point. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
const root = mkdtempSync(join(tmpdir(), "pi-project-new-chat-"));
const projects = ["project-1", "project-2", "project-3"].map(name => join(root, name));
const removable = join(root, "removable");
for (const p of [...projects, removable]) mkdirSync(p);
const { env: fixture, chats } = seedHistory(root, "project-ui", projects.map((cwd, i) => ({ cwd, messages: i ? [{ role: "user", content: "Existing conversation", timestamp: Date.now() }] : [] })));
let harness, socket, browser;
async function wait(predicate, label) {
	for (let i = 0; i < 1200; i++) { if (predicate()) return; await delay(25); }
	throw Error(`Timeout: ${label}`);
}
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: projects[0], ...fixture } });
	socket = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	const messages = [];
	socket.on("message", raw => messages.push(JSON.parse(raw)));
	await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
	const send = message => socket.send(JSON.stringify(message));
	send({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: "project-setup" });
	await wait(() => messages.some(m => m.type === "ready"), "setup ready");
	send({ type: "project_workspace_action", revision: 0, requestId: "create", action: { kind: "create", name: "Work" } });
	await wait(() => messages.some(m => m.requestId === "create"), "workspace created");
	const id = messages.find(m => m.requestId === "create").workspaceId;
	for (const [index, path] of [...projects, removable].entries()) {
		send({ type: "project_workspace_action", revision: index + 1, requestId: `add-${index}`, action: { kind: "add", id, path } });
		await wait(() => messages.some(m => m.requestId === `add-${index}`), "project added");
		assert(messages.find(m => m.requestId === `add-${index}`).ok);
	}
	browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
	const page = await browser.newPage({ locale: "zh-CN", hasTouch: true });
	page.setDefaultTimeout(10000);
	await page.addInitScript(() => sessionStorage.setItem("pi-web-client-id", "project-ui"));
	let state, snapshots = 0; const outgoing = [], errors = [];
	let holdNextAck = false, releaseAck;
	await page.routeWebSocket("**/ws", route => {
		const upstream = route.connectToServer();
		route.onMessage(payload => {
			outgoing.push(JSON.parse(String(payload)));
			upstream.send(payload);
		});
		upstream.onMessage(payload => {
			const m = JSON.parse(String(payload));
			if (m.type === "cwd_result" && holdNextAck) {
				holdNextAck = false;
				releaseAck = () => route.send(payload);
				return;
			}
			if (m.type === "notice" && m.level === "error") errors.push(m.text);
			if (m.type === "snapshot") { state = m.state; snapshots++; }
			if (m.type === "snapshot_delta") { state = { ...m.state, messages: [...state.messages, ...m.appended] }; snapshots++; }
			route.send(payload);
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await page.waitForFunction(() => !!document.querySelector("textarea"));
	await page.locator(`.project-item.active[title=${JSON.stringify(projects[0])}]`).waitFor();
	const projectOneConversation = state.conversationId;
	await page.locator(`.project-item[title=${JSON.stringify(projects[1])}]`).click();
	await page.locator(`.project-item.active[title=${JSON.stringify(projects[1])}]`).waitFor();
	await wait(() => state?.cwd === projects[1], "project-2 authoritative snapshot");
	const oldConversation = state.conversationId;
	const compose = name => page.getByRole("button", { name: `在「${name}」中新建对话`, exact: true });
	const shortcut = compose("project-2");
	assert((await shortcut.getAttribute("title")).includes(projects[1]));
	await shortcut.click();
	await wait(() => outgoing.some(m => m.type === "new_chat"), "new-chat request");
	await wait(() => errors.length || state.conversationId !== oldConversation, "new conversation committed");
	await page.locator(".chat-prompt-field:focus").waitFor();
	assert.deepEqual(errors, []);
	assert.deepEqual(outgoing.filter(m => m.type === "set_cwd").map(m => m.path), [projects[1]], "Browser must not navigate back to project-1");
	assert.equal(state.cwd, projects[1], "New chat after selecting project-2 must belong to project-2, not project-1");
	assert.equal(state.conversationId, state.sessionId);
	const newConversation = state.conversationId;
	const before = snapshots;
	await page.locator(`.project-item[title=${JSON.stringify(projects[1])}]`).click({ button: "right" });
	await page.locator(".workspace-project-menu").getByRole("menuitem", { name: "新对话", exact: true }).click();
	await wait(() => snapshots > before, "repeated new-chat snapshot");
	assert.equal(state.cwd, projects[1]);
	assert.equal(state.conversationId, newConversation, "Repeated new chat reuses the current project's blank");
	const input = page.locator(".chat-prompt-field");
	await input.fill("Local draft");
	const repeated = snapshots;
	await shortcut.press("Enter");
	await wait(() => snapshots > repeated && outgoing.filter(m => m.type === "new_chat").length === 3, "keyboard activation of quick action");
	await page.locator(".chat-prompt-field:focus").waitFor();
	assert.equal(state.conversationId, newConversation);
	assert.equal(await input.inputValue(), "Local draft", "quick action preserves the blank chat's local draft");
	assert.equal(outgoing.filter(m => m.type === "set_cwd").length, 1);
	await page.locator(`.project-item[title=${JSON.stringify(projects[0])}]`).click();
	await wait(() => state.cwd === projects[0], "return to project-1");
	assert.equal(state.conversationId, projectOneConversation, "The other project's blank remains independently available");
	const chatRequests = () => outgoing.filter(m => m.type === "new_chat");
	holdNextAck = true;
	await compose("project-3").click();
	await wait(() => releaseAck && state.cwd === projects[2], "target snapshot before acknowledgement");
	assert(await compose("project-3").isDisabled());
	assert.equal(chatRequests().length, 3, "a snapshot alone cannot authorize the follow-up");
	releaseAck();
	await wait(() => state.cwd === projects[2] && state.conversationId !== chats[2].id, "compose in another project with existing history");
	assert.equal(state.messages.length, 0);
	await page.locator(".chat-prompt-field:focus").waitFor({ timeout: 5000 });
	assert.deepEqual(chatRequests().slice(3), [{ type: "new_chat" }], "only one new chat reaches the destination");
	assert.deepEqual(outgoing.filter(m => m.type === "set_cwd").map(m => m.path), [projects[1], projects[0], projects[2]]);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.locator(".topbar .brand .panel-toggle").tap();
	const mobileCompose = compose("project-2");
	await mobileCompose.waitFor();
	const bounds = await mobileCompose.boundingBox();
	assert(bounds.width >= 44 && bounds.height >= 44);
	await mobileCompose.tap();
	await wait(() => state.cwd === projects[1] && chatRequests().length === 5, "return to the second project's draft");
	await page.waitForFunction(() => document.querySelector(".drawer-left").inert);
	assert.equal(state.conversationId, newConversation);
	await page.waitForFunction(() => document.querySelector(".chat-prompt-field:focus")?.value === "Local draft");
	assert.deepEqual(errors, []);

	await page.setViewportSize({ width: 1400, height: 900 });
	holdNextAck = true;
	releaseAck = undefined;
	await compose("project-1").click();
	await wait(() => releaseAck && state.cwd === projects[0], "hold an earlier switch");
	await page.locator(`.project-item[title=${JSON.stringify(projects[2])}]`).click();
	await wait(() => state.cwd === projects[2], "a different project selected while waiting");
	await page.locator(".project-item.active:not(.pending)").waitFor();
	releaseAck();
	await compose("project-3").click();
	await wait(() => chatRequests().length >= 6, "active project compose after a stale acknowledgement");
	assert.equal(chatRequests().length, 6, "a superseded switch never creates a chat");
	rmdirSync(removable);
	await compose("removable").click();
	await wait(() => errors.length > 0, "unavailable project reports the failed switch");
	await page.locator(".project-item.active:not(.pending)").waitFor();
	assert.equal(state.cwd, projects[2]);
	assert.equal(chatRequests().length, 6, "failure must not start a chat in the previous directory");
	assert.equal(outgoing.filter(m => m.type === "prompt").length, 0);
	console.log("PASS project-scoped compose, mobile focus, draft preservation, delayed acknowledgements and failure rollback");
} finally {
	await browser?.close(); socket?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true });
}
