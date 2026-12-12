/** End-to-end browser verification against the real locked OMP binary:
 *  thinking never swallowed (live + settled + thinkingWrap), reply intact,
 *  Goal banner, interactive Todos, and UsagePopover rate/limit rendering. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { ensureOmp } from "#omp-runtime";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { removeOmpFixture, cachedOmp } from "./lib/remove-omp-fixture.mjs";

const root = await mkdtemp(join(tmpdir(), "omp-browser-verify-"));
const home = join(root, "home"), profile = join(home, ".omp", "agent"), cwd = join(root, "workspace"), data = join(root, "data");
const cache = process.env.PI_WEB_OMP_CACHE_DIR ?? join(tmpdir(), "pi-harness-test-omp");
const tag = "omp-verify-" + randomUUID().slice(0, 8);
const thoughtText = `Checking workspace invariants for ${tag}.`;
const replyText = `Verified complete answer for ${tag}.`;

const model = createServer(async (req, res) => {
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[{"id":"mock","object":"model"}]}'); return; }
	for await (const _ of req) { /* drain */ }
	res.writeHead(200, { "content-type": "text/event-stream" });
	const chunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({ id: "r1", object: "chat.completion.chunk", model: "mock", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
	chunk({ role: "assistant", reasoning_content: thoughtText });
	await sleep(350);
	chunk({ content: replyText });
	chunk({}, "stop");
	res.end("data: [DONE]\n\n");
});

let harness, browser;
try {
	await ensureOmp(cache);
	await Promise.all([profile, cwd].map(p => mkdir(p, { recursive: true })));
	const port = await listenIsolated(model);
	await writeFile(join(profile, "models.yml"), JSON.stringify({
		providers: {
			mock: {
				api: "openai-completions",
				baseUrl: `http://127.0.0.1:${port}/v1`,
				apiKey: "fixture-only",
				models: [{ id: "mock", name: "Verify Mock", reasoning: true, input: ["text"], contextWindow: 65536, maxTokens: 2048 }],
			},
		},
	}));
	harness = await startIsolatedHarness({ env: { PI_WEB_OMP_CACHE_DIR: cache, PI_WEB_OMP_HOME: home, PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
	page.setDefaultTimeout(20000);
	const errors = [];
	page.on("pageerror", err => errors.push(err.message));

	let injectUsage = false;
	await page.routeWebSocket("**/ws", route => {
		const upstream = route.connectToServer();
		route.onMessage(raw => upstream.send(raw));
		upstream.onMessage(raw => {
			const msg = JSON.parse(String(raw));
			if (injectUsage && (msg.type === "snapshot" || msg.type === "snapshot_delta") && msg.state?.omp) {
				msg.state.omp.tokensPerSecond = 48.6;
				msg.state.omp.usageLimit = { stage: "low_priority", resetsAtSec: Math.floor(Date.now() / 1000) + 1800, allowanceLeftPercent: 35 };
			}
			route.send(JSON.stringify(msg));
		});
	});

	await page.goto(`http://127.0.0.1:${harness.port}`);
	const input = page.locator(".inputbar textarea");
	await input.waitFor();
	await page.locator(".inputbar .chip-model", { hasText: "Verify Mock" }).waitFor({ timeout: 30000 });

	// 1. Live thinking preview + settled thinking + visible reply
	await input.fill(`Verify ${tag}`);
	await input.press("Enter");
	await page.locator(".thinking.live .thinking-preview").filter({ hasText: thoughtText }).waitFor({ timeout: 25000 });
	await page.locator(".msg-assistant .msg-text").filter({ hasText: replyText }).waitFor({ timeout: 25000 });
	await page.locator(".thinking.live").waitFor({ state: "detached", timeout: 25000 });

	const settledThought = page.locator(".msg-assistant .thinking-stream:not(.live)").first();
	await settledThought.waitFor();
	await settledThought.locator("button.thinking-toggle").click();
	await settledThought.locator(".thinking-body").filter({ hasText: thoughtText }).waitFor();

	// 2. Settings -> Appearance -> thinkingWrap auto-expands thinking
	await page.locator(".topbar-more .chip").click();
	await page.locator(".dd-menu").getByRole("button", { name: /所有设置|All settings/ }).click();
	await page.locator(".settings-tab").filter({ hasText: /外观|Appearance/ }).click();
	const thinkSwitch = page.locator('.appearance-switch[aria-label="完整显示思考"], .appearance-switch[aria-label="Show full thinking"]');
	await thinkSwitch.click();
	await page.locator('.appearance-switch[aria-label="完整显示思考"][aria-checked="true"], .appearance-switch[aria-label="Show full thinking"][aria-checked="true"]').waitFor();
	await page.keyboard.press("Escape");

	// 3. Activity panel: Goal create/pause/drop + Todo add/toggle/remove
	await page.locator('[data-nav-id="trace"]').click();
	const activity = page.locator(".omp-activity");
	await activity.waitFor();

	const goalInput = activity.locator('input[placeholder*="目标"], input[placeholder*="Goal objective"]');
	await goalInput.fill(`Goal for ${tag}`);
	await activity.locator("button").filter({ hasText: /设定目标|Set goal/ }).click();
	const banner = page.locator(".omp-goal-banner");
	await banner.filter({ hasText: `Goal for ${tag}` }).waitFor();

	await activity.locator("button").filter({ hasText: /暂停|Pause/ }).click();
	await banner.filter({ hasText: "paused" }).waitFor();
	await activity.locator("button").filter({ hasText: /取消目标|Drop goal/ }).click();
	await banner.waitFor({ state: "detached" });

	const todoInput = activity.locator('input[placeholder*="待办"], input[placeholder*="New todo"]');
	await todoInput.fill(`Task ${tag}`);
	await activity.locator("button").filter({ hasText: /^添加$|^Add$/ }).click();
	const todoItem = activity.locator(".omp-todo-list li").filter({ hasText: `Task ${tag}` });
	await todoItem.waitFor();
	await todoItem.locator("button.btn").click();
	await todoItem.locator("button.btn").filter({ hasText: "in_progress" }).waitFor();
	await todoItem.locator("button.icon-btn").click();
	await todoItem.waitFor({ state: "detached" });

	// 4. UsagePopover renders tokensPerSecond + usageLimit
	injectUsage = true;
	await page.keyboard.press("Escape");
	// Re-open activity briefly to trigger omp_activity refresh -> server snapshot with injected rate/limit
	await page.locator('[data-nav-id="trace"]').click();
	await page.locator(".omp-activity").waitFor();
	await page.waitForTimeout(300);
	await page.keyboard.press("Escape");
	const usageTrigger = page.locator(".usage-trigger");
	await usageTrigger.waitFor();
	await usageTrigger.click();
	const popover = page.locator(".usage-popover");
	await popover.filter({ hasText: "48.6 tok/s" }).waitFor();
	await popover.filter({ hasText: "35%" }).waitFor();

	assert.deepEqual(errors, []);
	console.log("PASS real OMP browser verification: live+settled thinking, thinkingWrap, Goal banner, Todos, UsagePopover rate/limit");
} finally {
	await browser?.close();
	await harness?.stop();
	model.closeAllConnections();
	await new Promise(r => model.close(r));
	await removeOmpFixture(root, [home], cachedOmp(cache));
}
