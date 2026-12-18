import { openWorkbenchView } from "./lib/workbench-navigation.mjs";
import { seedHistory } from "./lib/pi-history-fixture.mjs";
/* Browser smoke test: boots the compiled server, opens the built UI in headless
 * Chromium, and exercises the terminal view end-to-end.
 * Run:  npm run build && node terminal-browser-test.mjs */
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { installPtyProbe, probeCommand, probeOutput } from "./lib/terminal-probe.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const workdir = mkdtempSync(join(tmpdir(), "piweb-ui-"));
const historyRoot = mkdtempSync(join(tmpdir(), "piweb-history-"));
const { env: fixture, chats: [initial] } = seedHistory(historyRoot, "terminal-ui", [{ cwd: workdir, title: "First terminal", messages: [{ role: "user", content: "First terminal", timestamp: Date.now() }] }]);
installPtyProbe(workdir);
let browser, server;

let passed = 0;
const check = (name, cond) => {
	if (cond) {
		passed++;
		console.log(`  ✓ ${name}`);
	} else {
		console.log(`  ✗ FAIL: ${name}`);
		process.exitCode = 1;
	}
};

async function main() {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: workdir, ...fixture } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({
		viewport: { width: 1400, height: 900 },
	});
	const consoleErrors = [];
	page.on("console", (m) => {
		if (m.type() === "error") consoleErrors.push(m.text());
	});
	page.on("pageerror", (e) => consoleErrors.push(String(e)));

	await page.addInitScript(() => sessionStorage.setItem("pi-web-client-id", "terminal-ui"));
	let readyId;
	page.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
		const event = JSON.parse(String(payload));
		if (event.type === "snapshot" || event.type === "snapshot_delta") readyId = event.state.runtime?.ready ? event.state.conversationId : undefined;
	}));
	async function waitForSession(matches) {
		const deadline = Date.now() + 25000;
		while (!readyId || !matches(readyId)) {
			if (Date.now() > deadline) throw Error("Expected Pi session was not bound");
			await delay(50);
		}
		return readyId;
	}
	page.setDefaultTimeout(8500);
	await page.goto(`http://127.0.0.1:${server.port}/`);
	// Wait for the session to be ready (hello/ready round-trip).
	await page.waitForSelector(".boot-wait", { state: "hidden", timeout: 60000 });
	await page.waitForSelector(".topbar", { timeout: 5000 });
	console.log("app booted");
	await page.locator('.workspace-start-create').click();
	await page.locator('.workspace-name-field input').fill('Terminal test');
	await page.locator('.workspace-name-actions button').last().click();
	await page.locator('.project-welcome .workspace-start-create').click();
	await page.locator('.fpk-modal-foot input').fill(workdir);
	await page.locator('.fpk-open-btn').click();
	await page.locator('.project-item.active').waitFor();

	// Switch to the terminal view.
	await openWorkbenchView(page, "terminal");
	await page.waitForSelector(".terminal-view", { timeout: 5000 });
	check("terminal view renders", await page.locator(".terminal-view").isVisible());
	check("command form removed", await page.locator(".term-command-section").count() === 0);
	if (await page.locator(".term-tab").count() === 0) await page.locator(".term-new-row").click();
	await page.waitForSelector(".term-tab", { timeout: 5000 });
	async function verifyTab(marker) {
		const active = page.locator(".term-xterm:not(.hidden)");
		await active.locator(".xterm-helper-textarea").click();
		await page.keyboard.type(probeCommand(marker));
		await page.keyboard.press("Enter");
		const output = active.locator(".xterm-rows").getByText(probeOutput(marker), { exact: false });
		await output.first().waitFor();
		check("active shell executed " + marker + " in the project", await output.first().isVisible());
	}
	await verifyTab("first");

	// Open a second plain shell tab.
	await page.click(".term-tabs-block .panel-new");
	await page.waitForSelector(".term-tab >> nth=1", { timeout: 5000 });
	await verifyTab("second");

	// Switch back to chat view — terminals must SURVIVE (no unmount kill).
	await openWorkbenchView(page, "chat");
	await page.locator(".terminal-view").waitFor({ state: "hidden" });
	await openWorkbenchView(page, "terminal");
	await page.locator(".term-tab").nth(1).waitFor();
	check(
		"terminals survive view switch",
		(await page.locator(".term-tab").count()) === 2,
	);

	// Close one tab — the other stays.
	await page.locator(".term-tab-close").first().click();
	await page.locator(".term-tab").nth(1).waitFor({ state: "detached" });
	check(
		"tab close removes one tab",
		(await page.locator(".term-tab").count()) === 1,
	);

	// Terminals belong to the project and survive selecting a different chat.
	await openWorkbenchView(page, "chat");
	const original = page.locator(".panel-left .session-item.active", { hasText: "First terminal" });
	await original.waitFor({ timeout: 20000 });
	await waitForSession(id => id === initial.id);
	await page.keyboard.press(process.platform === "darwin" ? "Meta+n" : "Control+n");
	const previous = page.locator(".panel-left .session-item:not(.active)", { hasText: "First terminal" });
	await previous.waitFor({ timeout: 25000 });
	const next = await waitForSession(id => id !== initial.id);
	check("switched to another native conversation", next !== initial.id);
	await previous.click();
	await original.waitFor();
	await waitForSession(id => id === initial.id);
	await openWorkbenchView(page, "terminal");
	await page.locator(".term-tab").first().waitFor();
	check("returning restores the shared project terminal", (await page.locator(".term-tab").count()) === 1);
	await verifyTab("restored");

	check("no console errors", consoleErrors.length === 0);
	if (consoleErrors.length > 0) {
		console.log("    console errors:", consoleErrors.slice(0, 5));
	}

	console.log(`\n${passed} checks passed`);
}

try {
	await main();
} finally {
	try { await browser?.close(); }
	finally {
		await server?.stop();
		rmSync(workdir, { recursive: true, force: true });
		rmSync(historyRoot, { recursive: true, force: true });
	}
}
