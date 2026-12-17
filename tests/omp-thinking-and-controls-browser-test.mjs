/** End-to-end browser verification against the real locked OMP binary:
 *  thinking never swallowed (live + settled + thinkingWrap), reply intact,
 *  Goal banner, interactive Todos, and UsagePopover rate/limit rendering. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openSessionControls, openWorkbenchView } from "./lib/workbench-navigation.mjs";
import { chromium } from "playwright-core";
import { ensureOmp } from "#omp-runtime";
import { writeProfile } from "./lib/omp-profile.mjs";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { removeOmpFixture, cachedOmp } from "./lib/remove-omp-fixture.mjs";

const root = await mkdtemp(join(tmpdir(), "omp-browser-verify-"));
const home = join(root, "home"), cwd = join(root, "workspace"), data = join(root, "data");
const cache = process.env.PI_WEB_OMP_CACHE_DIR ?? join(tmpdir(), "pi-harness-test-omp");
const tag = "omp-verify-" + randomUUID().slice(0, 8);
const thoughtText = `Checking workspace invariants for ${tag}.`;
const replyText = `Verified complete answer for ${tag}.`;

const finishAnswer = Promise.withResolvers();
const finishWrapped = Promise.withResolvers();
const wrappedText = "Checking full display on a new turn " + tag;
const model = createServer(async (req, res) => {
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[{"id":"mock","object":"model"}]}'); return; }
	let raw = "";
	for await (const chunk of req) raw += chunk;
	const isTurn = raw.includes(tag), wrapped = raw.includes('Verify full display ' + tag);
	res.writeHead(200, { "content-type": "text/event-stream" });
	const chunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({ id: "r1", object: "chat.completion.chunk", model: "mock", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
	chunk({ role: "assistant", reasoning_content: wrapped ? wrappedText : thoughtText });
	if (isTurn) await (wrapped ? finishWrapped : finishAnswer).promise;
	chunk({ content: wrapped ? "Second answer " + tag : replyText });
	chunk({}, "stop");
	res.end("data: [DONE]\n\n");
});

let harness, browser;
try {
	await ensureOmp(cache);
	await mkdir(cwd, { recursive: true });
	const port = await listenIsolated(model);
	writeProfile(home, {
		providers: {
			mock: {
				api: "openai-completions",
				baseUrl: `http://127.0.0.1:${port}/v1`,
				apiKey: "fixture-only",
				models: [{ id: "mock", name: "Verify Mock", reasoning: true, input: ["text"], contextWindow: 65536, maxTokens: 2048 }],
			},
		},
	}, {
		modelRoles: { default: "mock/mock", slow: "mock/mock:high" }, cycleOrder: ["default", "slow"],
	});
	harness = await startIsolatedHarness({ env: { PI_WEB_OMP_CACHE_DIR: cache, PI_WEB_OMP_HOME: home, PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
	page.setDefaultTimeout(20000);
	const errors = [];
	page.on("pageerror", err => errors.push(err.message));

	let injectUsage = false;
	let selectedEffort, confirmedEffort, selection;
	const prompts = [];
	const usageSent = Promise.withResolvers();
	await page.routeWebSocket("**/ws", route => {
		const upstream = route.connectToServer();
		route.onMessage(raw => {
			const msg = JSON.parse(String(raw));
			if (msg.type === "set_thinking") selectedEffort = msg.level;
			if (msg.type === "set_model") selection = msg;
			if (msg.type === "prompt") prompts.push(msg);
			upstream.send(raw);
		});
		upstream.onMessage(raw => {
			const msg = JSON.parse(String(raw));
			if (msg.type === "snapshot" || msg.type === "snapshot_delta") {
				confirmedEffort = msg.state?.thinkingLevel ?? confirmedEffort;
			}
			if (injectUsage && (msg.type === "snapshot" || msg.type === "snapshot_delta") && msg.state?.omp) {
				msg.state.omp.tokensPerSecond = 48.6;
				usageSent.resolve();
				msg.state.omp.usageLimit = { stage: "low_priority", resetsAtSec: Math.floor(Date.now() / 1000) + 1800, allowanceLeftPercent: 35 };
			}
			route.send(JSON.stringify(msg));
		});
	});

	await page.goto(`http://127.0.0.1:${harness.port}`);
	const input = page.locator(".inputbar textarea");
	await input.waitFor();
	await page.locator(".inputbar .chip-model", { hasText: "Verify Mock" }).waitFor({ timeout: 30000 });
	const effort = page.locator(".composer-effort-trigger");
	// Resolve a native quick role without submitting the surrounding text.
	await effort.waitFor();
	await input.fill("Check this @slow");
	const option = page.locator(".composer-choices [role=option]").filter({ hasText: "@slow" });
	await option.waitFor();
	assert.match(await option.innerText(), /Verify Mock/);
	await input.press("Enter");
	await effort.locator(".thinking-level-label").filter({ hasText: /^(高|High)$/ }).waitFor();
	assert.equal(await input.inputValue(), "Check this ");
	assert.equal(selection?.role, "slow");
	assert.equal(selection.modelId, "mock/mock");
	assert.equal(selection.thinkingLevel, "high");
	assert.equal(prompts.length, 0);
	await input.fill("");
	await effort.click();
	const next = page.locator(".composer-effort-menu .dd-item:not(.active)").filter({ hasText: /^(低|中|高|Low|Medium|High)$/ }).first();
	const nextLabel = await next.innerText();
	const previousEffort = confirmedEffort;
	await next.click();
	await effort.locator(".thinking-level-label").filter({ hasText: nextLabel }).waitFor();
	assert(selectedEffort && selectedEffort !== previousEffort);
	assert.equal(confirmedEffort, selectedEffort, "the native session confirms the selected thinking level");

	// 1. Live thinking preview + settled thinking + visible reply
	await input.fill(`Verify ${tag}`);
	await input.press("Enter");
	try {
		await page.locator(".execution-thinking[data-live] .execution-snippet").filter({ hasText: thoughtText }).waitFor({ timeout: 20000 });
	} finally { finishAnswer.resolve(); }
	await page.locator(".msg-assistant .msg-text").filter({ hasText: replyText }).waitFor({ timeout: 25000 });
	await page.locator(".execution-thinking[data-live]").waitFor({ state: "detached", timeout: 25000 });

	const settledThought = page.locator(".msg-assistant .execution-thinking:not([data-live])").first();
	await settledThought.waitFor();
	await settledThought.locator("button.execution-disclosure").click();
	await settledThought.locator(".execution-reasoning").filter({ hasText: thoughtText }).waitFor();

	// 2. Settings -> Appearance -> thinkingWrap auto-expands thinking
	await page.locator(".topbar-more .chip").click();
	await page.locator(".dd-menu").getByRole("button", { name: /所有设置|All settings/ }).click();
	await page.locator(".settings-tab").filter({ hasText: /外观|Appearance/ }).click();
	const thinkSwitch = page.locator('.appearance-switch[aria-label="完整显示思考"], .appearance-switch[aria-label="Show full thinking"]');
	await thinkSwitch.click();
	await page.locator('.appearance-switch[aria-label="完整显示思考"][aria-checked="true"], .appearance-switch[aria-label="Show full thinking"][aria-checked="true"]').waitFor();
	await page.keyboard.press("Escape");

	// A new segment has no manual expansion choice to mask the setting.
	await input.fill("Verify full display " + tag);
	await input.press("Enter");
	try {
		await page.locator(".execution-thinking[data-live] .execution-reasoning").filter({ hasText: wrappedText }).waitFor();
	} finally { finishWrapped.resolve(); }
	await page.locator(".msg-assistant .msg-text").filter({ hasText: "Second answer " + tag }).waitFor();
	await page.locator(".execution-thinking:not([data-live]) .execution-reasoning").filter({ hasText: wrappedText }).waitFor();

	// 3. Activity panel: Goal create/pause/drop + Todo add/toggle/remove
	const controls = await openSessionControls(page);
	await controls.locator('[data-control="goal"]').click();
	const goalInput = controls.locator('[data-section="goal"] textarea');
	await goalInput.fill(`Goal for ${tag}`);
	await controls.locator("button").filter({ hasText: /设定目标|Set goal/ }).click();
	const banner = page.locator(".omp-goal-banner");
	await banner.filter({ hasText: `Goal for ${tag}` }).waitFor();

	await controls.locator("button").filter({ hasText: /暂停|Pause/ }).click();
	await banner.filter({ hasText: /已暂停|Paused/ }).waitFor();
	await controls.locator("button").filter({ hasText: /取消目标|Drop goal/ }).click();
	await banner.waitFor({ state: "detached" });

	await page.keyboard.press("Escape");
	await openWorkbenchView(page, "trace");
	const activity = page.locator(".activity-panel .omp-activity");
	await page.locator(".activity-panel .activity-new-task").click();
	const todoInput = activity.locator('input[placeholder*="待办"], input[placeholder*="New todo"]');
	await todoInput.fill(`Task ${tag}`);
	await activity.locator("button").filter({ hasText: /^添加$|^Add$/ }).click();
	const todoItem = activity.locator(".omp-todo-list li").filter({ hasText: `Task ${tag}` });
	await todoItem.waitFor();
	await todoItem.locator("button.step-check").click();
	await todoItem.locator('button.step-check[title="In progress"], button.step-check[title="进行中"]').waitFor();
	assert(await todoItem.locator(".todo-remove").isHidden());
	await todoItem.locator("summary").press("Enter");
	await todoItem.locator("button.todo-remove").click();
	await todoItem.waitFor({ state: "detached" });

	// 4. UsagePopover renders tokensPerSecond + usageLimit
	injectUsage = true;
	await page.keyboard.press("Escape");
	// Re-open activity briefly to trigger omp_activity refresh -> server snapshot with injected rate/limit
	await openWorkbenchView(page, "trace");
	await page.locator(".omp-activity").waitFor();
	const timer = setTimeout(() => usageSent.reject(new Error("No refresh snapshot for usage projection")), 10000);
	try { await usageSent.promise; } finally { clearTimeout(timer); }
	await page.keyboard.press("Escape");
	const usageTrigger = page.locator(".usage-trigger");
	await usageTrigger.waitFor();
	await usageTrigger.click();
	const popover = page.locator(".usage-popover");
	await popover.filter({ hasText: "48.6 tok/s" }).waitFor();
	await popover.filter({ hasText: "35%" }).waitFor();

	assert.deepEqual(errors, []);
	console.log("PASS real OMP browser verification: @role, live+settled thinking, thinkingWrap, Goal banner, Todos, UsagePopover rate/limit");
} finally {
	finishAnswer.resolve(); finishWrapped.resolve();
	await browser?.close();
	await harness?.stop();
	model.closeAllConnections();
	await new Promise(r => model.close(r));
	await removeOmpFixture(root, [home], cachedOmp(cache));
}
