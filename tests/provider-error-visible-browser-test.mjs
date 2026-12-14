/** A settled provider failure with `content: []` must stay visible, not vanish. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-provider-error-"));
const agent = join(root, ".omp", "agent");
mkdirSync(agent, { recursive: true });
// A real 429 upstream keeps the failure shape honest: no content blocks, only
// stopReason "error" plus the provider text.
const lastPrompt = [];
const upstreamMock = createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }).end('{"data":[{"id":"fixture"}]}'); return; }
	lastPrompt.push(body);
	res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({
		error: { message: "AccountQuotaExceeded: You have exhausted your 5-hour quota. Please try again after 2025-11-30T14:04:51Z.", type: "quota_exceeded" },
	}));
});
await new Promise(resolve => upstreamMock.listen(0, "127.0.0.1", resolve));
const upstreamUrl = `http://127.0.0.1:${upstreamMock.address().port}/v1`;
writeFileSync(join(agent, "models.yml"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: upstreamUrl, apiKey: "unused", models: [{ id: "fixture", name: "Fixture", input: ["text"], contextWindow: 32000, maxTokens: 1024 }] } } }));
writeFileSync(join(agent, "config.yml"), "retry:\n  enabled: false\n");

const question = { id: "u-quota", role: "user", content: [{ type: "text", text: "可以帮我全部提交到 github 吗" }], timestamp: 1 };
// Each failed native retry can produce an assistant message with
// no content blocks and the provider text in `errorMessage`.
const quotaError = index => ({
	id: `a-quota-${index}`,
	role: "assistant",
	content: [],
	stopReason: "error",
	errorMessage: "429 Provider returned error: AccountQuotaExceeded — 5-hour quota exhausted",
	timestamp: 2 + index,
});
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_WEB_OMP_HOME: root } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	page.setDefaultTimeout(15000);
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	let socket, baseline, live;
	let overrides;
	await page.routeWebSocket("**/ws", route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(raw => upstream.send(raw));
		upstream.onMessage(raw => {
			const message = JSON.parse(String(raw));
			if (message.type === "snapshot") {
				baseline = message.state;
				live = baseline;
				if (overrides) message.state = { ...baseline, ...overrides };
			} else if (message.type === "snapshot_delta") {
				live = live && { ...live, ...message.state, messages: [...live.messages, ...message.appended] };
				if (overrides) return;
			}
			route.send(JSON.stringify(message));
		});
	});
	const emit = patch => {
		overrides = { ...overrides, ...patch };
		baseline = { ...baseline, rev: baseline.rev + 1 };
		socket.send(JSON.stringify({ type: "snapshot", state: { ...baseline, ...overrides } }));
	};
	await page.goto(`http://127.0.0.1:${harness.port}`);
	const input = page.locator(".inputbar textarea");
	await input.waitFor();
	for (let i = 0; i < 2000 && !live?.omp?.ready; i++) await new Promise(resolve => setTimeout(resolve, 20));
	assert(live?.omp?.ready, "OMP became ready");
	mkdirSync("tests/scratch", { recursive: true });

	// Ask through OMP and keep the local provider's 429 reason visible.
	await input.fill("可以帮我全部提交到 github 吗");
	await input.press("Enter");
	const failure = page.locator(".msg-provider-error");
	await failure.filter({ hasText: "AccountQuotaExceeded" }).waitFor({ timeout: 45000 });
	assert(lastPrompt.length >= 1, "the browser request reached the fixture provider");
	const settled = live.messages.findLast(message => message.role === "assistant");
	assert.equal(settled.stopReason, "error");
	assert.deepEqual(settled.content, [], "the stored failure really has content: []");
	assert.match(settled.errorMessage, /AccountQuotaExceeded/);
	assert.equal(await page.locator(".msg-user").count(), 1, "the question stays on screen");
	assert.equal(await input.isEnabled(), true, "the composer returns to idle");
	await page.screenshot({ path: "tests/scratch/provider-error-real-429.png" });

	// Four identical failed retries fold into one row that still shows the reason.
	emit({ messages: [question, quotaError(0), quotaError(1), quotaError(2), quotaError(3)], isStreaming: false, streamingMessage: null });
	await failure.filter({ hasText: "5-hour quota exhausted" }).waitFor();
	assert.equal(await page.locator(".msg-provider-error").count(), 1);
	assert.match(await failure.locator(".msg-error-count").innerText(), /×4/);
	assert.equal(await page.locator('[data-msg-id="a-quota-1"] .msg-provider-error').count(), 0, "repeats stay folded");
	await page.screenshot({ path: "tests/scratch/provider-error-quota.png" });

	// A truncated turn with no body still renders its explanation.
	emit({ messages: [question, { id: "a-limited", role: "assistant", content: [], stopReason: "length" }] });
	const truncation = page.locator('[data-msg-id="a-limited"] .reply-output-limit');
	await truncation.waitFor();
	assert.match(await truncation.innerText(), /输出上限/);
	await page.screenshot({ path: "tests/scratch/provider-error-truncation.png" });

	// A long gateway payload must wrap instead of widening the page on a phone.
	await page.setViewportSize({ width: 390, height: 844 });
	emit({ messages: [question, { id: "a-long", role: "assistant", content: [], stopReason: "error", errorMessage: '429 Provider returned error: {"error":{"message":"AccountQuotaExceeded: You have exhausted your 5-hour quota.","request_id":"req_2f9c1b7a8d4e6f0a1b2c3d4e5f60718293a4b5c6"}}' }] });
	await page.locator('[data-msg-id="a-long"] .msg-provider-error').waitFor();
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "long provider errors wrap in a narrow viewport");
	await page.screenshot({ path: "tests/scratch/provider-error-narrow.png" });
	await page.setViewportSize({ width: 1280, height: 900 });

	// Genuinely empty replies (an interrupted retry) still render no row at all —
	// the anchor span stays for search/jump but carries no visible content.
	emit({ messages: [question, { id: "a-blank", role: "assistant", content: [], stopReason: "stop" }] });
	await page.waitForTimeout(150);
	assert.equal(await page.locator('[data-msg-id="a-blank"]:visible').count(), 0);
	assert.equal(await page.locator(".msg-assistant").count(), 0);

	assert.deepEqual(errors, []);
	console.log("PASS real 429 with content: [] stays visible; folded repeats, empty-body truncation, long payload and blank replies behave");
} finally {
	await browser?.close(); await harness?.stop();
	await new Promise(resolve => upstreamMock.close(resolve));
	// Windows can briefly keep OMP's extracted native module locked after exit.
	rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
