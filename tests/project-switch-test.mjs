import { historyFixture } from "./lib/omp-history-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import WebSocket from "ws";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { testEnv, scrubHostEnv } from "./lib/test-env.mjs";

scrubHostEnv();

const base = mkdtempSync(join(tmpdir(), "pi-switch-"));
const histories = [];
const projects = ["short-a", "short-b", "long-c"].map((name) => join(base, name));
for (const [i, project] of projects.entries()) {
	mkdirSync(project, { recursive: true });
	writeFileSync(join(project, `project-${i}.txt`), `project ${i}`);
	const messages = []; histories.push({ cwd: project, messages });
	for (let n = 0; n < (i === 2 ? 250 : 2); n++) {
		messages.push({ role: "user", content: [{ type: "text", text: `fixture-${i}-${n}` }], timestamp: Date.now() });
		messages.push({ role: "assistant", content: [{ type: "text", text: `reply-${i}-${n} ` + "example text ".repeat(40) }], api: "openai-completions", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
	}
}
assert.equal(spawnSync("git", ["init", "-q", projects[2]]).status, 0);
const fixture = historyFixture(base, "switch-ui", histories);
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
assert(port >= 8900);
mkdirSync(join(base, "data"), { recursive: true });
writeFileSync(join(base, "data", "project-workspaces.json"), JSON.stringify({ revision: 1, workspaces: [{ id: "switch-fixture", name: "Projects", paths: projects }] }));
const server = spawn(process.execPath, ["dist/server/index.js"], { env: { ...testEnv(), PORT: String(port), PI_WEB_CWD: projects[0], ...fixture }, stdio: ["ignore", "pipe", "pipe"] });
let logs = ""; server.stderr.on("data", (d) => { logs += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, browser;
try {
	for (let n = 0; n < 100; n++) {
		try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch {}
		if (n === 99) throw new Error(logs);
		await sleep(100);
	}
	ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
	const messages = [];
	ws.on("message", (raw) => messages.push(JSON.parse(raw)));
	await new Promise((r) => ws.once("open", r));
	const send = (msg) => ws.send(JSON.stringify(msg));
	const wait = async (test) => {
		for (let n = 0; n < 300; n++) { const m = messages.find(test); if (m) return m; await sleep(20); }
		throw new Error("message timeout: " + messages.slice(-3).map((m) => m.type));
	};
	send({ type: "hello", clientId: "switch-protocol" });
	await wait((m) => m.type === "snapshot");
	for (let n = 0; n < 12; n++) send({ type: "set_cwd", path: projects[n % 3], requestId: `rapid-${n}` });
	const last = await wait((m) => m.type === "cwd_result" && m.requestId === "rapid-11");
	assert.equal(last.ok, true); assert.equal(last.cwd, projects[2]);
	await wait((m) => m.type === "snapshot" && m.state.cwd === projects[2]);
	send({ type: "set_cwd", path: join(base, "missing"), requestId: "failure" });
	const failed = await wait((m) => m.type === "cwd_result" && m.requestId === "failure");
	assert.equal(failed.ok, false); assert.equal(failed.cwd, projects[2]);
	send({ type: "list_files" });
	assert.equal((await wait((m) => m.type === "files")).cwd, projects[2]);
	console.log("PASS protocol: rapid switches, final target, failure rollback, scoped listing");
	browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
	const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
	await page.addInitScript(() => sessionStorage.setItem("pi-web-client-id", "switch-ui"));
	const outgoing = [], diagnostics = [];
	let browserSocket;
	await page.routeWebSocket("**/ws", (route) => {
		browserSocket = route;
		const backend = route.connectToServer();
		route.onMessage((raw) => { outgoing.push(JSON.parse(String(raw))); backend.send(raw); });
		backend.onMessage((raw) => {
			const msg = JSON.parse(String(raw));
			if (["snapshot","snapshot_delta","cwd_result","notice"].includes(msg.type)) diagnostics.push([msg.type,msg.state?.cwd ?? msg.cwd,msg.ok,msg.state?.messages?.length ?? msg.appended?.length,msg.state?.errorMessage ?? msg.error ?? msg.text,msg.state?.conversationId,msg.state?.omp?.ready]);
			// Keep acknowledgements slow enough to exercise the display-only state.
			if (["snapshot", "snapshot_delta", "cwd_result"].includes(msg.type)) setTimeout(() => route.send(raw), 150);
			else route.send(raw);
		});
	});
	await page.goto(`http://127.0.0.1:${port}`);
	// Dismiss first-run model setup without configuring or invoking a model.
	await page.waitForSelector(".inputbox textarea");
	await page.keyboard.press("Escape");
	if (await page.locator(".setup-modal .modal-head > button").isVisible()) await page.locator(".setup-modal .modal-head > button").click();
	await page.waitForSelector(`.project-item[title="${projects[1]}"]`);
	const select = async (i) => {
		const elapsed = await page.evaluate(async ({ project, marker }) => {
			const start = performance.now();
			document.querySelector(`.project-item[title="${project}"]`).click();
			await new Promise((resolve, reject) => {
				const check = () => {
					const main = document.querySelector(".messages");
					if (main?.textContent.includes(marker)) requestAnimationFrame(() => resolve());
					else if (performance.now() - start > 45000) reject(new Error("content timeout"));
					else requestAnimationFrame(check);
				}; check();
			});
			return performance.now() - start;
		}, { project: projects[i], marker: `fixture-${i}-` }).catch(error => { throw Error(error.message + " " + JSON.stringify([outgoing.filter(m=>m.type==="hello"),diagnostics.slice(-18),histories.map(h=>[h.cwd,h.messages.length])])); });
		await page.waitForFunction(() => !document.querySelector('.protocol-banner[role="status"]'));
		return elapsed;
	};
	console.log(`First visit content: ${(await select(1)).toFixed(1)}ms`); await select(0);
	const input = page.locator(".inputbox textarea");
	await input.fill("draft-a"); await select(1); await input.fill("draft-b"); await select(0);
	assert.equal(await input.inputValue(), "draft-a");
	const times = [];
	for (let n = 0; n < 20; n++) times.push(await select(n % 2 === 0 ? 1 : 0));
	times.sort((a, b) => a - b);
	console.log(`Cached project content first-frame P95 (${times.length} samples): ${times[Math.ceil(times.length * .95) - 1].toFixed(1)}ms`);
	await select(2); await select(0); const long = await select(2);
	console.log(`Long conversation cached first-frame: ${long.toFixed(1)}ms`);
	// A synthetic scroll alone is a layout change. Wheel away from the end to pause following.
	await page.locator(".messages").hover();
	await page.mouse.wheel(0, -650);
	await page.waitForFunction(() => {
		const el = document.querySelector(".messages");
		return el.scrollHeight - el.clientHeight - el.scrollTop > 300;
	});
	await page.waitForTimeout(100);
	const scrollBefore = await page.locator(".messages").evaluate((el) => el.scrollTop);
	await select(0); await select(2);
	const scrollAfter = await page.locator(".messages").evaluate((el) => el.scrollTop);
	assert(Math.abs(scrollBefore - scrollAfter) < 5, `scroll restored: ${scrollBefore} -> ${scrollAfter}`);
	// Repeated view switches must preserve the terminal instance and render content.
	await page.locator('[data-nav-id="terminal"]').click();
	await page.waitForSelector(".xterm-screen");
	await page.locator('[data-nav-id="review"]').click();
	await page.waitForSelector(".changes-panel");
	const viewTimes = [];
	for (let n = 0; n < 20; n++) {
		viewTimes.push(await page.evaluate(async (view) => {
			const start = performance.now();
			const tab = document.querySelector(`[data-nav-id="${view}"]`);
			if (!tab) throw new Error(`Missing ${view} tab`);
			tab.click();
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			const content = document.querySelector(view === "terminal" ? ".xterm-screen" : ".changes-panel");
			if (!content?.getBoundingClientRect().height) throw new Error("view content is hidden");
			return performance.now() - start;
		}, n % 2 ? "review" : "terminal"));
	}
	viewTimes.sort((a, b) => a - b);
	assert.equal(outgoing.filter((m) => m.type === "terminal_create").length, 1);
	assert.equal(outgoing.filter((m) => m.type === "prompt").length, 0);
	console.log(`Visited view content P95: ${viewTimes[18].toFixed(1)}ms; one terminal created`);
	await page.locator('[data-nav-id="chat"]').click();
	await input.fill("reconnect draft");
	browserSocket.close();
	await page.waitForTimeout(1800);
	await page.waitForFunction(() => !document.querySelector(".inputbox textarea").disabled);
	assert.equal(await input.inputValue(), "reconnect draft");
	assert(outgoing.filter((m) => m.type === "hello").length >= 2);
	console.log("PASS browser: delayed synchronization, actual content, drafts, scroll restoration, retained views, reconnect");
} finally {
	ws?.close();
	await browser?.close();
	server.kill("SIGTERM");
	await new Promise((r) => { if (server.exitCode !== null) r(); else server.once("exit", r); });
	rmSync(base, { recursive: true, force: true });
}
