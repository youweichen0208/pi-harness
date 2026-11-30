/** Browser-only directory fixtures; ordinary composer and real host transport. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { scrubHostEnv } from "./lib/test-env.mjs";
scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-image-ui-"));
mkdirSync(join(root, "agent"));
writeFileSync(join(root, "agent", "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "fixture", models: [{ id: "chat" }] } } }));
writeFileSync(join(root, "agent", "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "chat" }));
const server = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: join(root, "agent") } });
const browser = await chromium.launch({ executablePath: CHROME_PATH });
try {
	for (const [locale, theme] of [["zh", "warm"], ["en", "warm"], ["zh", "graphite"], ["en", "graphite"]]) {
		const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
		await context.addInitScript(({locale,theme}) => { localStorage.setItem("pi-harness:lang", locale); localStorage.setItem("pi-harness:theme", theme); localStorage.setItem("pi-harness:theme-follow", "false"); }, {locale,theme});
		const page = await context.newPage();
		const requests = [], submitted = [], errors = [];
		page.on("pageerror", error => errors.push(error.message));
		let socket, hold = false, ready;
		const loaded = new Promise(resolve => { ready = resolve; });
		const models = [{ provider: "alpha", id: "same", name: "Painter" }, { provider: "beta", id: "same", name: "Painter" }];
		const respond = (req, values = models) => socket.send(JSON.stringify({ type: "image_models", reqId: req.reqId, conversationId: req.conversationId, codemode: true, models: values }));
		await page.routeWebSocket("**/ws", route => {
			socket = route; const upstream = route.connectToServer();
			route.onMessage(raw => {
				const m = JSON.parse(String(raw));
				if (m.type === "get_image_models") { requests.push(m); if (!hold) respond(m); return; }
				if (m.type === "prompt") { submitted.push(m); return; }
				upstream.send(raw);
			});
			upstream.onMessage(raw => { const m = JSON.parse(String(raw)); if (m.type === "snapshot") { m.state.piConfigured = true; if (m.state.sessionId) ready(); } route.send(JSON.stringify(m)); });
		});
		await page.goto(`http://127.0.0.1:${server.port}`);
		await loaded;
		await page.waitForFunction(() => { const field = document.querySelector(".chat-prompt-field"); return field && !field.disabled; });
		const trigger = page.locator('.image-request-anchor > button');
		await trigger.waitFor();
		await page.locator('input[type="file"]').first().setInputFiles({ name: "reference.txt", mimeType: "text/plain", buffer: Buffer.from("Attachment fixture") });
		await page.locator('.attach-chip').waitFor();
		const draft = page.locator('.chat-prompt-field'); await draft.fill("Existing draft");
		await trigger.focus(); await trigger.press("Enter");
		const panel = page.locator('.image-request-popover');
		await panel.locator('select option').nth(2).waitFor({ state: "attached" });
		await page.waitForFunction(() => document.activeElement?.matches(".image-request-popover textarea"));
		await panel.locator('textarea').press('Tab');
		assert(await panel.locator('select').evaluate(el => el === document.activeElement));
		assert(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
		for (const ratio of ['1:1', '16:9', '9:16', '4:3', '3:4']) {
			const actual = await panel.getByRole('button', { name: ratio, exact: true }).locator('rect').evaluate(rect => Number(rect.getAttribute('width')) / Number(rect.getAttribute('height')));
			const [w, h] = ratio.split(':').map(Number); assert(Math.abs(actual - w / h) < 0.001);
		}
		const apply = panel.locator('footer button').last();
		await panel.locator('textarea').fill("A blue bird");
		assert(await apply.isDisabled(), "multiple models require a choice");
		await panel.locator('select').selectOption(JSON.stringify(["beta", "same"]));
		await panel.getByRole('button', { name: '16:9', exact: true }).click();
		await panel.getByRole('button', { name: '2K', exact: true }).click();
		await apply.click();
		assert.match(await draft.inputValue(), /Existing draft[\s\S]*"provider":"beta","id":"same"[\s\S]*"aspectRatio":"16:9","size":"2K"[\s\S]*A blue bird/);
		await page.waitForFunction(() => document.activeElement?.matches(".chat-prompt-field"));
		assert.equal(submitted.length, 0);
		assert.equal(await page.locator(".attach-chip").count(), 1, "applying image settings retains attachments");
		// A response from an earlier open instance cannot replace the latest directory.
		hold = true; await trigger.click();
		await page.waitForFunction(() => !!document.querySelector('.image-request-popover'));
		await panel.locator('textarea').press('Escape');
		assert(await trigger.evaluate(el => el === document.activeElement));
		const old = requests.at(-1);
		await trigger.click(); await page.waitForTimeout(50);
		const latest = requests.at(-1); assert.notEqual(old.reqId, latest.reqId);
		respond(latest, [models[0]]); respond(old, [models[1]]);
		await panel.locator('select option').nth(1).waitFor({ state: "attached" });
		assert.equal(await panel.locator('select').inputValue(), JSON.stringify(["alpha", "same"]));
		await panel.locator('textarea').fill("Default image");
		await apply.click();
		assert((await draft.inputValue()).includes('"provider":"alpha","id":"same"'));
		hold = false;
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 900 }); await trigger.click();
			await panel.locator('select option').nth(2).waitFor({ state: "attached" });
			await panel.locator('textarea').fill("Preview");
			assert.equal(await panel.locator('textarea').inputValue(), "Preview");
			const rect = await panel.boundingBox(); assert(rect && rect.x >= 0 && rect.x + rect.width <= width + 1 && rect.y >= 0);
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
			await page.waitForTimeout(100);
			assert.equal(await panel.locator('textarea').inputValue(), "Preview");
			await page.screenshot({ path: join(tmpdir(), `pi170-image-${locale}-${theme}-${width}.png`) });
			await panel.locator('textarea').press('Escape');
		}
		hold = true;
		for (const scenario of ["empty", "disabled", "failure"]) {
			const count = requests.length;
			await trigger.click();
			for (let i = 0; i < 100 && requests.length === count; i++) await page.waitForTimeout(10);
			const req = requests.at(-1);
			socket.send(JSON.stringify({ type: "image_models", reqId: req.reqId, conversationId: req.conversationId, codemode: scenario !== "disabled", models: scenario === "empty" ? [] : models, ...(scenario === "failure" ? { error: "Fixture load failure" } : {}) }));
			await panel.getByRole('status').waitFor();
			assert(await apply.isDisabled());
			if (scenario === "failure") {
				const count = requests.length;
				await panel.getByRole('button', { name: locale === "en" ? "Retry" : "重试", exact: true }).click();
				for (let i = 0; i < 100 && requests.length === count; i++) await page.waitForTimeout(10);
				assert(requests.length > count);
			}
			await panel.locator('textarea').press('Escape');
		}
		await trigger.click(); socket.close();
		await panel.getByText(locale === "en" ? "Disconnected. Reconnect to try again." : "连接断开，请连接后重试。", { exact: true }).waitFor();
		assert(await apply.isDisabled());
		assert.deepEqual(errors, []);
		await context.close();
		console.log(`PASS ${locale}/${theme}: draft, provider identity, defaults, stale responses, Escape/focus and 390px layout`);
	}
} finally { await browser.close(); await server.stop(); rmSync(root, { recursive: true, force: true }); }
