import { historyFixture } from "./lib/omp-history-fixture.mjs";
/** Switching projects must also change the owner of every new-chat entry point. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
const root = mkdtempSync(join(tmpdir(), "pi-project-new-chat-"));
const projects = ["project-1", "project-2"].map(name => join(root, name));
for (const p of projects) mkdirSync(p);
const fixture = historyFixture(root, "project-ui", projects.map((cwd, i) => ({ cwd, messages: i ? [{ role: "user", content: "Existing conversation", timestamp: Date.now() }] : [] })));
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
	send({ type: "hello", clientId: "project-setup" });
	await wait(() => messages.some(m => m.type === "ready"), "setup ready");
	send({ type: "project_workspace_action", revision: 0, requestId: "create", action: { kind: "create", name: "Work" } });
	await wait(() => messages.some(m => m.requestId === "create"), "workspace created");
	const id = messages.find(m => m.requestId === "create").workspaceId;
	for (const [index, path] of projects.entries()) {
		send({ type: "project_workspace_action", revision: index + 1, requestId: `add-${index}`, action: { kind: "add", id, path } });
		await wait(() => messages.some(m => m.requestId === `add-${index}`), "project added");
		assert(messages.find(m => m.requestId === `add-${index}`).ok);
	}
	browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
	const page = await browser.newPage({ locale: "zh-CN" });
	await page.addInitScript(() => sessionStorage.setItem("pi-web-client-id", "project-ui"));
	let state, snapshots = 0; const outgoing = [], errors = [];
	page.on("websocket", ws => {
		ws.on("framesent", ({ payload }) => outgoing.push(JSON.parse(String(payload))));
		ws.on("framereceived", ({ payload }) => {
			const m = JSON.parse(String(payload));
			if (m.type === "notice" && m.level === "error") errors.push(m.text);
			if (m.type === "snapshot") { state = m.state; snapshots++; }
			if (m.type === "snapshot_delta") { state = { ...m.state, messages: [...state.messages, ...m.appended] }; snapshots++; }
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
	await page.locator(`.project-item[title=${JSON.stringify(projects[1])}]`).click({ button: "right" });
	await page.locator(".workspace-project-menu").getByRole("menuitem", { name: "新对话", exact: true }).click();
	await wait(() => outgoing.some(m => m.type === "new_chat"), "new-chat request");
	await wait(() => errors.length || state.conversationId !== oldConversation, "new conversation committed");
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
	await page.locator(`.project-item[title=${JSON.stringify(projects[0])}]`).click();
	await wait(() => state.cwd === projects[0], "return to project-1");
	assert.equal(state.conversationId, projectOneConversation, "The other project's blank remains independently available");
	console.log("PASS project switch/new chat ownership, same-project blank reuse and other-project isolation");
} finally {
	await browser?.close(); socket?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true });
}
