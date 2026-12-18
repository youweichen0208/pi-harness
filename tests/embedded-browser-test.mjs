// Exercise the real Electron window, server IPC and the pinned Pi SDK with a local model and login site.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron } from "playwright-core";
import { terminalTurn } from "./lib/pi-terminal.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { connectWorkbench, observeWorkbench, textOf, toolCalls, toolName } from "./lib/pi-workbench.mjs";
import { checkBrowserExpansion, openRuntimeSettings, openWorkbenchView } from "./lib/workbench-navigation.mjs";
import { openTool } from "./lib/chat-actions.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-embedded-"));
const cwd = join(root, "workspace");
mkdirSync(cwd);
let app, page, wire, env, pending, observed, directAvailable, modelCalls = 0;
const clients = [], browserCalls = [];
const model = createServer(async (req, res) => {
	if (req.method === "GET") {
		res.writeHead(200, { "content-type": "application/json" }).end('{"data":[{"id":"fixture","object":"model"}]}');
		return;
	}
	let body = "";
	for await (const chunk of req) body += chunk;
	const request = JSON.parse(body);
	modelCalls++;
	const name = request.tools?.find(tool => toolName(tool.function?.name) === "embedded_browser")?.function.name;
	directAvailable = !!name;
	const direct = pending;
	pending = undefined;
	if (!direct) observed = request.messages.findLast(m => m.role === "tool");
	const delta = direct && name ? { tool_calls: [{
		index: 0, id: "call_" + modelCalls, type: "function", function: { name, arguments: JSON.stringify(direct) },
	}] } : { content: "Completed." };
	res.writeHead(200, { "content-type": "text/event-stream" });
	for (const choice of [
		{ index: 0, delta, finish_reason: null },
		{ index: 0, delta: {}, finish_reason: direct && name ? "tool_calls" : "stop" },
	])
		res.write(
			"data: " + JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: "fixture", choices: [choice] }) + "\n\n",
		);
	res.end("data: [DONE]\n\n");
});
let slowRequestCount = 0, blockedDestination;
async function waitForSlowRequest(count) {
	for (let i = 0; i < 100 && slowRequestCount < count; i++) await sleep(100);
	assert.ok(slowRequestCount >= count, "guest started the pending navigation");
}
let failNavigation = true;
const site = createServer((req, res) => {
	res.setHeader("content-type", "text/html");
	if (req.url === "/frames") return res.end(`<meta charset="utf-8"><title>Frame shell</title><iframe src="/frame-inner"></iframe><iframe src="http://localhost:${site.address().port}/frame-inner"></iframe>`);
	if (req.url === "/frame-inner") return res.end('<meta charset="utf-8"><h1>HELLO-IFRAME</h1><input aria-label="Nested field"><button>下载</button><iframe src="/frame-deep"></iframe>');
	if (req.url === "/frame-deep") return res.end('<p>DEEP FRAME</p>');
	if (req.url === "/icon.svg") {
		res.setHeader("content-type", "image/svg+xml");
		return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="23" fill="blue"/></svg>');
	}
	if (req.url === "/wide") return res.end('<title>Wide</title><link rel="icon" href="/icon.svg"><main style="width:1100px">Wide layout</main>');
	if (req.url === "/slow") { slowRequestCount++; return; }
	if (req.url === "/retry") {
		if (failNavigation) { res.destroy(); return; }
		return res.end("<title>Recovered</title>");
	}
	if (req.url === "/blocked") { res.writeHead(302, { location: blockedDestination }); res.end(); return; }
	if (req.url === "/redirect") { res.writeHead(302, { location: "/landing" }); res.end(); return; }
	if (req.url === "/visual") return res.end(`<title>Visual</title><style>* {caret-color:transparent}canvas {position:absolute;left:45px;top:40px;width:45px;height:40px;background:green}</style>
		<canvas onclick="document.title='Canvas clicked'"></canvas><form onsubmit="event.preventDefault(); document.title='Sent '+(++window.count)"><input autofocus></form>
		<a href="/icon"><img alt="Account options"></a><a href="/settings?token=private" style="display:block;height:1px"></a><button></button><script>window.count=0</script><details><summary>Details</summary><a href="/page2">Next</a></details>`);
	if (req.url === "/page2") return res.end("<title>Second page</title>Second page result");
	if (req.url === "/login") {
		res.writeHead(303, { location: "/", "set-cookie": "auth=yes; HttpOnly; Max-Age=3600; SameSite=Lax" });
		return res.end();
	}
	res.end(
		req.headers.cookie?.includes("auth=yes")
			? '<title>Account</title><p>Private project 314</p><input aria-label="Name"><button onclick="document.title=document.querySelector(\'input\').value">Save</button><p>' + "long ".repeat(5100) + 'DistantResult</p>'
			: '<title>Login</title><a href="/login">Sign in</a>',
	);
});
async function launch() {
	app = await _electron.launch({
		args: [".", "--force-device-scale-factor=2", "--user-data-dir=" + join(root, "profile")],
		env,
	});
	await app.firstWindow();
	for (let i = 0; i < 150; i++) {
		page = app.windows().find(w => w.url().startsWith("http://127.0.0.1:"));
		if (page) break;
		await sleep(100);
	}
	assert.ok(page, "application window");
	page.setDefaultTimeout(10000);
	await page.waitForURL("http://127.0.0.1:*/**");
	const current = wire = observeWorkbench({ timeout: 45000 });
	page.on("websocket", ws => {
		if (new URL(ws.url()).pathname !== "/ws") return;
		ws.on("framesent", ({ payload }) => current.sent.push(JSON.parse(String(payload))));
		ws.on("framereceived", ({ payload }) => current.receive(payload));
	});
	await page.reload();
	await wire.ready("fixture");
	assert.equal(wire.state.runtime.permissions?.desktop, false);
	const nav = page.locator(".unified-nav");
	const browser = nav.locator('[data-nav-id="browser"]');
	const files = nav.locator(".workspace-files-toggle");
	await browser.waitFor({ state: "attached" });
	assert.equal((await browser.textContent()).trim(), "Web");
	assert.equal(await nav.locator('[data-nav-id="nodes"] + [data-nav-id="browser"]').count(), 1);
	await openWorkbenchView(page, "browser");
	await page.locator(".embedded-viewport").waitFor();
	assert.equal(await files.getAttribute("aria-expanded"), "false");
	assert.equal(await page.locator('.drawer-tasks[role="dialog"]').count(), 0, "a closed drawer must not hide the native browser");
	await files.click();
	await page.locator('.drawer-right .tree-root').waitFor();
	assert.equal(await files.getAttribute("aria-expanded"), "true", "Files remains available to close the tree");
	const overlay = page.locator('.drawer-right[role="dialog"]');
	if (await overlay.count()) {
		await overlay.locator(".fluid-drawer-close").click();
		await overlay.waitFor({ state: "detached" });
		assert.equal(await files.getAttribute("aria-expanded"), "false");
	}
	// Leave room for the 65px resize below, even on a small virtual display.
	if (await page.evaluate(() => innerWidth < 1200)) {
		await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
			.find(w => w.webContents.getURL().startsWith("http://127.0.0.1:")).setSize(1200, 800));
		await page.waitForFunction(() => innerWidth >= 1200);
	}
	await openWorkbenchView(page, "browser");
	assert.equal(await browser.getAttribute("aria-current"), "page");
	await page.locator(".embedded-viewport").waitFor();
	const terminal = nav.locator('[data-nav-id="terminal"]');
	await openWorkbenchView(page, "terminal");
	assert.equal(await terminal.getAttribute("aria-expanded"), "true");
	await openWorkbenchView(page, "browser");
	assert.equal(await terminal.getAttribute("aria-expanded"), "false");
	assert(await page.locator(".workspace-tools").isHidden(), "closed tool panels cannot occlude the native browser");
	await page.locator(".embedded-viewport").waitFor();
}
async function go() {
	const home = page.locator(".browser-start-search input");
	const field = await home.isVisible() ? home : page.locator(".embedded-toolbar input");
	if (field === home) {
		assert(await page.getByRole("heading", { name: "pi-harness", exact: true }).getByRole("img", { name: "pi-harness" }).isVisible());
		await home.focus();
		const ring = el => [getComputedStyle(el).outlineStyle, getComputedStyle(el.parentElement).outlineStyle];
		assert.deepEqual(await home.evaluate(ring), ["none", "solid"]);
		await home.press("Tab");
		const submit = page.locator(".browser-start-search button");
		assert(await submit.evaluate(el => el === document.activeElement));
		assert.deepEqual(await submit.evaluate(ring), ["solid", "none"]);
	}
	await field.fill("http://127.0.0.1:" + site.address().port);
	await field.press("Enter");
}
async function direct(args) {
	const start = wire.messages.length, before = wire.events.length;
	pending = args;
	observed = undefined;
	await wire.turn("Use the embedded browser for the requested fixture check.", { browser: {
		async submit(text) {
			const after = wire.sent.length, composer = page.locator(".inputbar textarea");
			await composer.fill(text);
			await composer.press("Enter");
			return wire.wait(() => wire.sent.slice(after).find(m => m.type === "prompt" && m.text === text), "desktop prompt");
		},
	} });
	const messages = wire.messages.slice(start);
	const call = toolCalls(messages).find(b => toolName(b.name) === "embedded_browser");
	assert(call, "browser call projected by Pi");
	const result = messages.find(m => m.role === "toolResult" && m.toolCallId === call.id);
	assert(result && observed?.tool_call_id === call.id, "the model received the matching browser result");
	const end = wire.events.slice(before).find(e => e.type === "tool_status" && e.toolCallId === call.id && !e.running);
	assert(end && end.isError === !!result.isError, "browser result and completion event agree");
	const text = textOf(result);
	browserCalls.push({ isError: end.isError, stale: text.includes("stale_snapshot") });
	return text;
}
async function newChat() {
	const prior = wire.id;
	await page.keyboard.press(process.platform === "darwin" ? "Meta+n" : "Control+n");
	await wire.wait(() => wire.id !== prior && wire.state.runtime?.ready && !wire.messages.length, "empty desktop chat");
	await page.locator(".embedded-browser").waitFor({ state: "hidden" });
}
try {
	await listenIsolated(model);
	await listenIsolated(site);
	env = testEnv({ PI_WEB_CWD: cwd, ...profileEnv(join(root, "data"), {
		settings: { defaultProvider: "fixture", defaultModel: "fixture", lastChangelogVersion: "1.10.0", quietStartup: true },
		models: { providers: { fixture: {
			api: "openai-completions", baseUrl: "http://127.0.0.1:" + model.address().port, apiKey: "fixture",
			models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text", "image"], contextWindow: 256000, maxTokens: 8000 }],
		} } },
	}) });
	await launch();
	if (process.env.PI_BROWSER_TEST_SCREENSHOT)
		await page.locator(".embedded-browser").screenshot({ path: process.env.PI_BROWSER_TEST_SCREENSHOT });
	await go();
	const guestTitle = title => page.locator('.embedded-tabs [aria-pressed="true"][aria-busy="false"]').filter({ hasText: title }).waitFor();
	await guestTitle("Login");
	const siteOrigin = "http://127.0.0.1:" + site.address().port;
	const address = page.locator(".embedded-toolbar input");
	async function enterUrl(path) {
		await address.fill(siteOrigin + path);
		await address.press("Enter");
	}
	await enterUrl("/wide");
	await guestTitle("Wide");
	const icon = page.locator(".embedded-tabs .selected img");
	await icon.waitFor();
	assert.match(await icon.getAttribute("src"), /^data:image\/png;base64,/);
	assert.deepEqual(await icon.evaluate(async image => {
		await image.decode();
		return [image.naturalWidth, image.naturalHeight];
	}), [32, 32], "only the rasterized guest icon reaches the workbench");
	const external = page.locator(".browser-external");
	assert.equal(await external.getAttribute("href"), siteOrigin + "/wide");
	assert.equal(await external.getAttribute("target"), "_blank");
	await external.click({ trial: true });
	await address.fill("unfinished address");
	await address.press("Escape");
	assert.equal(await address.inputValue(), siteOrigin + "/wide");
	assert.equal(await external.getAttribute("href"), siteOrigin + "/wide", "editing does not change the current page link");
	const guestFits = () => app.evaluate(({ webContents }) => webContents.getAllWebContents()
		.find(w => w.getTitle() === "Wide").executeJavaScript("document.documentElement.scrollWidth <= innerWidth + 1"));
	const handle = page.locator(".resize-browser");
	const rect = await handle.boundingBox();
	const panelWidth = () => page.locator(".embedded-browser").evaluate(el => el.clientWidth);
	const before = await panelWidth();
	await page.mouse.move(rect.x + rect.width / 2, rect.y + 12);
	await page.mouse.down();
	await page.mouse.move(rect.x - 65, rect.y + 12, { steps: 5 });
	await page.mouse.up();
	assert(await panelWidth() > before + 50, "drag widens the browser");
	for (let i = 0; i < 50 && !await guestFits(); i++) await sleep(100);
	assert(await guestFits(), "wide page fits after dragging");
	const firstSlow = slowRequestCount + 1;
	await enterUrl("/slow#/login?RelayState=fixture");
	await waitForSlowRequest(firstSlow);
	await page.locator('.embedded-tabs [aria-pressed="true"][aria-busy="true"]').waitFor();
	assert(await page.locator(".browser-ask").isDisabled());
	assert(await page.locator(".browser-capture").isDisabled());
	await enterUrl("/redirect");
	await page.waitForFunction(() => document.querySelector(".embedded-toolbar input").value.endsWith("/landing"));
	await page.locator('.embedded-tabs [aria-pressed="true"][aria-busy="false"]').waitFor();
	assert.equal(await icon.count(), 0, "the previous page's favicon is cleared on navigation");
	assert(await page.locator(".browser-ask").isEnabled());
	assert(await page.locator(".browser-capture").isEnabled());
	assert.equal(await page.locator(".embedded-browser [role=alert]").count(), 0, "replacement navigation must not display an IPC error");
	await enterUrl("/retry#/login?RelayState=fixture");
	const navigationAlert = page.locator(".embedded-browser [role=alert]");
	await navigationAlert.waitFor();
	assert.doesNotMatch(await navigationAlert.innerText(), /IPC|invoking remote method|RelayState/i);
	failNavigation = false;
	await navigationAlert.getByRole("button", { name: /重试|retry/i }).click();
	await guestTitle("Recovered");
	assert.equal(await address.inputValue(), siteOrigin + "/retry#/login?RelayState=fixture");
	blockedDestination = new URL("/blocked-by-policy?RelayState=fixture", page.url()).href;
	await enterUrl("/blocked");
	await navigationAlert.filter({ hasText: "UNSUPPORTED_URL" }).waitFor();
	assert.equal(await navigationAlert.getByRole("button").count(), 0);
	await enterUrl("/");
	await guestTitle("Login");
	await app.evaluate(async ({ webContents }) => {
		const w = webContents.getAllWebContents().find(c => c.getTitle() === "Login");
		await w.executeJavaScript("document.querySelector('a').click()");
	});
	await guestTitle("Account");
	const composer = page.locator(".inputbar textarea");
	const beforeDraft = wire.sent.filter(event => event.type === "prompt").length;
	await composer.fill("page title?");
	await page.locator(".browser-ask").click();
	const draft = await composer.inputValue();
	assert(draft.endsWith("page title?") && draft !== "page title?");
	await page.locator(".browser-ask").click();
	assert.equal(await composer.inputValue(), draft);
	await page.locator(".browser-capture").click();
	const thumbnail = page.locator(".inputbar .attach-chip.image");
	await thumbnail.locator("img").waitFor();
	assert.equal(await composer.inputValue(), draft, "the screenshot preserves the page question");
	assert.equal(wire.sent.filter(event => event.type === "prompt").length, beforeDraft, "only the user submits a page question");
	await thumbnail.locator(".attach-remove").click();
	await composer.fill("");
	assert.equal(await page.locator(".embedded-browser input[type=checkbox]").count(), 0, "opening the browser authorizes the active conversation");
	const read = { action: "read" };
	const result = await direct(read);
	assert.equal(directAvailable, true, "the first model request must declare the current-page tool");
	assert.match(result, /Private project 314/);
	const readTool = await openTool(page, observed.tool_call_id);
	assert.equal((await readTool.locator(".execution-verb").innerText()).trim(), "Read page");
	const snapshotCard = readTool.locator(".snapshot-card");
	await snapshotCard.locator(".snap-title").filter({hasText:"Account"}).waitFor();
	assert.match(await snapshotCard.locator(".snap-url").innerText(), /^http:\/\/127\.0\.0\.1:/);
	assert.equal(await snapshotCard.locator(".snap-json").count(), 0);
	const getToken = result => {
		const { snapshot } = JSON.parse(result);
		assert.match(snapshot, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
		return snapshot;
	};
	const token = getToken(result);
	assert.match(
		await direct({ action: "fill", snapshot: token, element: 1, text: "Saved314", purpose: "Fill the account name" }),
		/Done/,
	);
	assert.equal(await page.locator(".browser-confirmation").count(), 0, "purpose alone does not request a confirmation");
	const fresh = getToken(await direct(read));
	const clickSave = snapshot => direct({ action: "click", snapshot, element: 2 });
	const cancelled = clickSave(fresh);
	const confirmation = page.locator(".browser-confirmation");
	await confirmation.getByRole("button").first().click();
	assert.match(await cancelled, /cancelled/);
	await guestTitle("Account");
	const nextToken = getToken(await direct(read));
	const accepted = clickSave(nextToken);
	await confirmation.getByRole("button").last().click();
	assert.match(await accepted, /Done/);
	assert.match(await direct({ action: "find", text: "DistantResult" }), /DistantResult/);
	await guestTitle("Saved314");

	await setBrowserGlobal(false); // Exercise the explicitly disabled mode before global authorization checks.
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("http://127.0.0.1:")).hide());
	assert.match(await direct({ action: "read" }), /inactive/, "hiding the window revokes non-global control");
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("http://127.0.0.1:")).show());
	assert.match(await direct({ action: "read" }), /Private project 314/, "focusing the restored window resumes the visible panel authorization");
	async function setBrowserGlobal(enabled) {
		const settings = await openRuntimeSettings(page);
		const name = /允许桌面对话后台读取和导航浏览器|Allow background browser reading and navigation/;
		const toggle = settings.getByRole("checkbox", { name });
		// React reflects the persisted permission after the server acknowledges it.
		if (await toggle.isChecked() !== enabled) await toggle.click();
		await wire.wait(() => wire.state.runtime.permissions?.browserGlobal === enabled, "desktop browser permission");
		await settings.getByRole("checkbox", { name, checked: enabled }).waitFor();
		assert.equal(JSON.parse(readFileSync(join(root, "data", "document-extensions.json"), "utf8")).browserGlobalEnabled, enabled);
		await page.keyboard.press("Escape");
		await page.locator(".settings-modal").waitFor({ state: "hidden" });
	}
	async function waitGuest(title) {
		for (let i = 0; i < 100; i++) {
			if (await app.evaluate(({ webContents }, expected) => webContents.getAllWebContents().some(w => w.getTitle() === expected), title)) return;
			await sleep(100);
		}
		throw Error(`Missing guest title: ${title}`);
	}
	async function authCookie() {
		const cookies = await page.context().cookies(page.url());
		return cookies.map(cookie => `${cookie.name}=${cookie.value}`).join("; ");
	}
	async function checkUnprivilegedClient(clientId, wiki = false) {
		const project = join(root, clientId);
		mkdirSync(project);
		const client = await connectWorkbench(new URL(page.url()).port, {
			clientId, cookie: await authCookie(), wikiCwd: wiki ? project : undefined, timeout: 45000,
		});
		clients.push(client);
		await client.ready("fixture");
		if (!wiki) await client.selectWorkspace(project);
		const before = modelCalls;
		await client.turn("Inspect available tools");
		assert.ok(modelCalls > before);
		assert.equal(directAvailable, false, "embedded_browser is absent outside desktop chat");
		assert.equal(client.state.runtime.permissions, undefined);
		const denied = await client.request({
			type: "pi_permission", conversationId: client.id, key: "browserGlobal", enabled: true, version: "stale",
		}, e => e.type === "notice" && e.level === "error");
		assert.match(denied.text ?? denied.message, /Desktop permission unavailable/);
	}
	assert.match(await direct({action:"find", query:"DistantResult"}), /DistantResult/);
	assert.match(await direct({action:"clickAt", x:10, y:10}), /Missing snapshot\. Required for click, fill, type, key, scroll, clickAt and scrollAt/, "a missing snapshot fails in execute with recovery guidance, not in the native validator");
	assert.match(await direct({action:"find", query:"  "}), /Provide text to find/);
	const tabs = JSON.parse(await direct({action:"tabs"}));
	const tabsTool = await openTool(page, observed.tool_call_id);
	assert.equal((await tabsTool.locator(".execution-verb").innerText()).trim(), "Listed tabs");
	const visualUrl = "http://127.0.0.1:" + site.address().port + "/visual";
	const nextSlow = slowRequestCount + 1;
	const opening = direct({action:"openTab", url:siteOrigin + "/slow#/sso?RelayState=fixture"});
	await waitForSlowRequest(nextSlow);
	await page.locator('.embedded-tabs [aria-pressed="true"][aria-busy="true"]').waitFor();
	await enterUrl("/visual");
	assert.match(await opening, /interrupted/);
	await guestTitle("Visual");
	assert(await app.evaluate(({ webContents }) => webContents.getAllWebContents()
		.some(w => w.getTitle() === "Visual" && !w.isLoadingMainFrame())), "the replacement page is ready to read");
	failNavigation = true;
	const failed = await direct({action:"navigate", snapshot:getToken(await direct({action:"read"})), url:siteOrigin + "/retry#/login?RelayState=fixture"});
	assert.match(failed, /ERR_EMPTY_RESPONSE/);
	assert.doesNotMatch(failed, /invoking remote method|RelayState/i);
	failNavigation = false;
	await navigationAlert.getByRole("button").click();
	await guestTitle("Recovered");
	assert.match(await direct({action:"navigate", snapshot:getToken(await direct({action:"read"})), url:visualUrl}), /Navigated/);
	await guestTitle("Visual");
	await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(w => w.getTitle() === "Visual").setZoomFactor(1.25));
	const view = JSON.parse(await direct({action:"view"}));
	const pixels = await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(w => w.getTitle() === "Visual").executeJavaScript("({w:innerWidth,h:innerHeight})"));
	const hit = direct({action:"clickAt", snapshot:view.snapshot, x:Math.round(65*view.width/pixels.w), y:Math.round(55*view.height/pixels.h), purpose:"Select the green canvas"});
	await confirmation.getByRole("button").last().click();
	assert.match(await hit, /Done/);
	await guestTitle("Canvas clicked");
	await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(w => w.getTitle() === "Canvas clicked").executeJavaScript("document.querySelector('input').focus()"));
	const inputSnapshot = getToken(await direct({action:"view"}));
	assert.match(await direct({action:"type", text:"example", snapshot:inputSnapshot}), /Done/);
	assert.equal(await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(w => w.getTitle() === "Canvas clicked").executeJavaScript("document.querySelector('input').value")), "example");
	const stale = JSON.parse(await direct({action:"type", text:"outdated", snapshot:inputSnapshot}));
	assert.match(stale.message, /Read the active tab again/);
	assert.match(stale.snapshot, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, "a stale reply carries a fresh snapshot");
	assert.ok(Array.isArray(stale.elements) && stale.elements.length > 0, "a stale reply carries the current elements");
	assert.match(stale.hint, /view/);
	const press = direct({action:"key", key:"Enter", snapshot:getToken(await direct({action:"view"}))});
	await confirmation.getByRole("button").last().click();
	assert.match(await press, /Done/);
	await guestTitle("Sent 1");
	const overview = JSON.parse(await direct({action:"read"}));
	assert(overview.elements.some(el => el.label === "Account options"));
	assert(overview.elements.some(el => el.label === new URL("/settings", visualUrl).href));
	assert.match(overview.hint, /view/);
	assert.match(await direct({action:"fill", snapshot:overview.snapshot, element:overview.elements.find(el => el.role === "button").id, text:"test"}), /Unsupported field/);
	const refreshed = JSON.parse(await direct({action:"read"}));
	assert.match(await direct({action:"find", query:"Details"}), /Details/);
	const expand = refreshed.elements.find(el => el.label === "Details");
	assert.match(await direct({action:"click", element:expand.id, snapshot:refreshed.snapshot}), /Done/, "find keeps the read snapshot usable");
	const expanded = JSON.parse(await direct({action:"read"}));
	assert.match(await direct({action:"click", element:expanded.elements.find(el => el.label === "Next").id, snapshot:expanded.snapshot}), /Done/);
	assert.match(await direct({action:"read"}), /Second page result/);
	await direct({action:"navigate", snapshot:getToken(await direct({action:"read"})), url:siteOrigin + "/frames"});
	await guestTitle("Frame shell");
	const framed = JSON.parse(await direct({action:"read"}));
	assert.match(framed.text, /HELLO-IFRAME/); assert.match(framed.text, /DEEP FRAME/);
	assert(framed.frames.some(frame => frame.status === "unread"));
	assert.match(framed.hint, /cross-origin/);
	const nestedField = framed.elements.find(element => element.label === "Nested field");
	assert(nestedField.frame > 0);
	assert.match(await direct({action:"fill", snapshot:framed.snapshot, element:nestedField.id, text:"nested-value", purpose:"Fill the nested field"}), /Done/);
	assert.equal(await page.locator(".browser-confirmation").count(), 0, "purpose does not request a confirmation for fill");
	assert.match(await direct({action:"find", query:"DEEP FRAME"}), /DEEP FRAME/);

	const afterFill = JSON.parse(await direct({ action: "tabs" }));
	assert.equal(afterFill.snapshot, undefined, "find and tabs do not issue a snapshot after fill");
	assert(afterFill.tabs.some(tab => tab.id === tabs.active && tab.title === "Saved314"));
	assert.match(await direct({ action: "selectTab", tab: tabs.active }), /Tab selected/);
	await guestTitle("Saved314");
	// A background tab can already have this title. Wait for the selected
	// WebContentsView to finish reflowing before using screenshot coordinates.
	await app.evaluate(({ webContents }) => webContents.getAllWebContents()
		.find(w => w.getTitle() === "Saved314").executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))"));
	const scrollSnapshot = JSON.parse(await direct({action:"view"}));
	assert.match(await direct({action:"scrollAt", x:40, y:170, direction:"down", snapshot:scrollSnapshot.snapshot}), /Done/);
	assert.ok(await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(w => w.getTitle() === "Saved314").executeJavaScript("scrollY > 0")));
	const beforeResize = getToken(await direct({action:"view"}));
	await checkBrowserExpansion(page);
	assert.match(await direct({action:"clickAt", x:10, y:10, snapshot:beforeResize}), /Read the active tab again/);
	const priorTab = getToken(await direct(read));
	await page.locator(".embedded-toolbar > button").first().click();
	await page.locator(".embedded-viewport section").waitFor();
	await go();
	await guestTitle("Account");
	assert.match(
		await direct({ action: "click", snapshot: priorTab, element: 2 }),
		/Read the active tab again/,
	);
	await newChat();
	assert.match(await direct(read), /inactive/);
	await openWorkbenchView(page, "browser");
	await guestTitle("Account");
	assert.match(await direct(read), /Private project 314/);
	await page.locator(".embedded-toolbar").first().locator("button").last().click();
	assert.match(await direct(read), /inactive/);
	await setBrowserGlobal(true);
	const priorOwner = wire.id + "/" + wire.state.runtime.hostId;
	const hiddenAccount = JSON.parse(await direct({ action: "read" }));
	assert.match(hiddenAccount.text, /Private project 314/);
	await newChat();
	assert.match(await direct({ action: "read" }), /Private project 314/, "global authorization survives switching to another normal conversation without reopening the panel");
	// A delayed renderer command from the prior chat must not authorize
	// screenshots or input by the new owner, even with shared text access.
	await openWorkbenchView(page, "browser");
	await guestTitle("Account");
	await page.evaluate(old => window.electronAPI.browser("open", old), priorOwner);
	const shared = JSON.parse(await direct({ action: "read" }));
	assert.match(shared.text, /Private project 314/);
	assert.match(await direct({ action: "view" }), /visible/);
	assert.match(await direct({ action: "fill", text: "wrong chat", element: 1, snapshot: shared.snapshot }), /visible/);
	await page.evaluate(id => window.electronAPI.browser("open", id), wire.id + "/" + wire.state.runtime.hostId);
	assert.match(await direct({ action: "view" }), /snapshot/);
	await page.locator(".embedded-toolbar").first().locator("button").last().click();
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("http://127.0.0.1:")).hide());
	assert.match(await direct({ action: "read" }), /Private project 314/);
	assert.match(await direct({ action: "view" }), /visible/);
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("http://127.0.0.1:")).show());
	assert.match(await direct({ action: "find", query: "DistantResult" }), /DistantResult/);
	const accountNavigation = JSON.parse(await direct({ action: "read" }));
	assert.match(await direct({ action: "navigate", snapshot: accountNavigation.snapshot, url: visualUrl }), /Navigated/);
	await waitGuest("Visual");
	const hiddenVisual = JSON.parse(await direct({ action: "read" }));
	for (const args of [
		{ action: "view" },
		{ action: "click", snapshot: hiddenVisual.snapshot, element: 1 },
		{ action: "clickAt", snapshot: hiddenVisual.snapshot, x: 10, y: 10 },
		{ action: "fill", snapshot: hiddenVisual.snapshot, element: 1, text: "hidden" },
		{ action: "scroll", snapshot: hiddenVisual.snapshot, direction: "down" },
		{ action: "scrollAt", snapshot: hiddenVisual.snapshot, x: 10, y: 10, direction: "down" },
		{ action: "type", snapshot: hiddenVisual.snapshot, text: "hidden" },
		{ action: "key", snapshot: hiddenVisual.snapshot, key: "Tab" },
	]) assert.match(await direct(args), /visible/, JSON.stringify(args));
	assert.match(await direct({ action: "fill", snapshot: hiddenVisual.snapshot, element: 1, text: "hidden" }), /Ask the user to open the Web panel in this conversation, then retry/);
	assert.equal(await page.locator(".browser-confirmation").count(), 0);
	// URL-only actions need no snapshot, and purpose no longer forces a confirmation.
	assert.match(await direct({ action: "navigate", url: siteOrigin + "/page2", purpose: "Background navigation" }), /Navigated/);
	await waitGuest("Second page");
	assert.match(await direct({ action: "navigate", url: visualUrl }), /Navigated/);
	await waitGuest("Visual");
	assert.match(await direct({ action: "openTab", url: siteOrigin + "/page2" }), /Tab opened/);
	await waitGuest("Second page");
	const backgroundTabs = JSON.parse(await direct({ action: "tabs" }));
	const targetTab = backgroundTabs.tabs.find(tab => tab.title === "Visual");
	assert.match(await direct({ action: "selectTab", tab: targetTab.id }), /Tab selected/);
	assert.match(await direct({ action: "read" }), /Visual/);
	await checkUnprivilegedClient("other-web-client");
	await checkUnprivilegedClient("wiki-browser-client", true);
	const beforeCancel = JSON.parse(await direct({ action: "read" }));
	const cancelSlow = slowRequestCount + 1;
	const cancelledNavigation = direct({ action: "navigate", snapshot: beforeCancel.snapshot, url: siteOrigin + "/slow" });
	await waitForSlowRequest(cancelSlow);
	await setBrowserGlobal(false);
	assert.match(await cancelledNavigation, /disabled/i);
	assert.match(await cancelledNavigation, /Read the active tab again/i);
	assert.match(await direct({ action: "read" }), /inactive/);
	await app.evaluate(({ webContents }, origin) => { for (const wc of webContents.getAllWebContents()) if (wc.getURL().startsWith(origin)) wc.stop(); }, siteOrigin);
	for (let i = 0; i < 100 && await app.evaluate(({ webContents }) => webContents.getAllWebContents().some(wc => wc.isLoadingMainFrame())); i++) await sleep(100);
	await setBrowserGlobal(true);
	assert.match(await direct({ action: "read" }), /Visual/);
	await setBrowserGlobal(false);
	await app.close();
	app = null;
	await launch();
	await go();
	await guestTitle("Account");
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()
			.find(w => w.webContents.getURL().startsWith("http://127.0.0.1:"))
			.setSize(840, 680),
	);
	await page.waitForFunction(() => innerWidth <= 840);
	const panel = page.locator(".embedded-browser");
	const narrow = await panel.boundingBox();
	assert.ok(narrow.width >= 310 && narrow.x + narrow.width <= 841);
	await panel.locator(".embedded-toolbar > button").nth(1).click();
	await page.waitForFunction(w => document.querySelector(".embedded-browser").clientWidth > w, narrow.width);
	await panel.locator(".embedded-toolbar > button").nth(1).click();
	await app.evaluate(async ({ webContents }) => {
		const guest = webContents.getAllWebContents().find(w => w.getTitle() === "Account");
		await guest.executeJavaScript("window.open('/popup','fixtureLogin'); void 0", true);
	});
	// Electron publishes the tab at creation, before its navigation commits.
	await page.waitForFunction(() => document.querySelectorAll(".embedded-tabs > div").length === 2 &&
		document.querySelector(".embedded-toolbar input")?.value.endsWith("/popup"));
	await app.evaluate(async ({ webContents }) => {
		const popup = webContents.getAllWebContents().find(w => w.getURL().endsWith("/popup"));
		if (!popup || !(await popup.executeJavaScript("!!window.opener && !window.electronAPI && !window.require")))
			throw Error("Popup opener or isolation lost");
	});
	await page.locator(".embedded-toolbar").first().locator("button").last().click();
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("http://127.0.0.1:")).setSize(1440, 900));
	await app.evaluate(({ webContents }, origin) => {
		for (const wc of webContents.getAllWebContents()) if (wc.getURL().startsWith(origin)) wc.close();
	}, siteOrigin);
	await setBrowserGlobal(true);
	const blank = JSON.parse(await direct({ action: "read" }));
	assert.equal(blank.text, "New tab");
	assert.match(await direct({ action: "navigate", snapshot: blank.snapshot, url: siteOrigin }), /Navigated/);
	await waitGuest("Account");
	assert.match(await direct({ action: "read" }), /Private project 314/);
	await setBrowserGlobal(false);
	await page.evaluate(() => localStorage.setItem("pi-harness:lang", "en"));
	await page.reload();
	const settings = await openRuntimeSettings(page);
	const englishGlobal = settings.getByRole("checkbox", { name: "Allow background browser reading and navigation in desktop chats" });
	await englishGlobal.waitFor();
	assert.equal(await englishGlobal.isChecked(), false);
	await page.keyboard.press("Escape");
	await newChat();
	const beforeTerminal = modelCalls;
	await terminalTurn({ wire, page, width: 1440, lang: "en", input: "desktop terminal", reply: "Completed.", evidence: "tui-electron" });
	assert.equal(modelCalls, beforeTerminal + 1);
	assert(!directAvailable, "the CLI cannot request the embedded browser");
	assert(browserCalls.some(call => call.stale && !call.isError));
	assert(browserCalls.some(call => call.isError));
	console.log("PASS embedded browser visible flow, global background text/navigation, revocation, empty tabs, client isolation and persistent session");
} catch (err) {
	console.error("Guest state", await app?.evaluate(({ webContents }) => webContents.getAllWebContents().map(w => ({
		title: w.getTitle(), loading: w.isLoadingMainFrame(), type: w.getType(),
	}))).catch(() => []), "tabs", await page?.locator(".embedded-tabs .browser-tab").evaluateAll(tabs =>
		tabs.map(t => [t.title, t.getAttribute("aria-busy"), t.getBoundingClientRect().width])).catch(() => []));
	if (process.env.PI_UI_EVIDENCE_DIR) await page?.screenshot({ path: join(process.env.PI_UI_EVIDENCE_DIR, "browser-failure.png") }).catch(() => {});
	console.error(
		page?.url(),
		(
			await page
				?.locator("body")
				.innerText()
				.catch(() => "")
		)?.slice(0, 2400),
	);
	throw err;
} finally {
	for (const client of clients) client.close();
	await app?.close();
	model.close();
	site.close();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
