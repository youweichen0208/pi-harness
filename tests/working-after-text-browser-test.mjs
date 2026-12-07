/** Running text is not a settled task: exercise the real chat lifecycle presentation. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { contrastRatios } from "./lib/contrast.mjs";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-working-text-"));
const user = { id: "user", role: "user", content: [{ type: "text", text: "Update the domain model" }] };
const answer = { id: "answer", role: "assistant", content: [{ type: "text", text: "Migration is valid. Now the domain model change." }] };
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: join(root, "agent") } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	page.setDefaultTimeout(5000);
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	let socket, baseline;
	let overrides = { messages: [user, answer], isStreaming: true, streamingMessage: null, piConfigured: true };
	await page.routeWebSocket("**/ws", route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(raw => upstream.send(raw));
		upstream.onMessage(raw => {
			const message = JSON.parse(String(raw));
			if (message.type === "snapshot") {
				baseline = message.state;
				message.state = { ...baseline, ...overrides };
			} else if (message.type === "snapshot_delta") return;
			route.send(JSON.stringify(message));
		});
	});
	const emit = patch => {
		overrides = { ...overrides, ...patch };
		baseline = { ...baseline, rev: baseline.rev + 1 };
		socket.send(JSON.stringify({ type: "snapshot", state: { ...baseline, ...overrides } }));
	};
	await page.goto(`http://127.0.0.1:${harness.port}`);
	const working = page.locator(".trailing-working .waiting-indicator");
	await working.filter({ hasText: "Thinking" }).waitFor();
	assert.equal(await working.locator(".waiting-brand").count(), 0);
	const label = working.locator(".waiting-label");
	// Sample pixels on the real waiting label. A moving CSS background can still
	// paint a flat word if its highlight starts outside the clipped text.
	const frames = [];
	for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
		await label.evaluate((el, fraction) => {
			const [flow] = el.getAnimations();
			flow.pause();
			flow.currentTime = Number(flow.effect.getTiming().duration) * fraction;
		}, fraction);
		frames.push(await label.screenshot());
	}
	assert.equal(new Set(frames.slice(0, 4).map(frame => frame.toString("base64"))).size, 4);
	assert(frames[0].equals(frames[4]), "the highlight should loop without jumping");
	await label.evaluate(el => el.getAnimations()[0].play());
	for (const theme of ["light", "dark"]) {
		await page.evaluate(theme => document.documentElement.dataset.appearance = theme, theme);
		const stop = page.locator(".chat-composer .composer-action.stop");
		assert.deepEqual(await stop.evaluate(el => [el.offsetWidth, el.offsetHeight]), [32, 32]);
		for (const palette of ["lavender", "blue", "mint", "rose", "gray"]) {
			const expected = await page.evaluate(palette => {
				document.documentElement.dataset.bubbleColor = palette;
				const probe = document.createElement("span");
				probe.style.color = `var(--message-${palette}-send)`;
				document.body.append(probe);
				const color = getComputedStyle(probe).color;
				probe.remove();
				return color;
			}, palette);
			const field = page.locator(".chat-composer textarea");
			await field.fill("draft");
			await page.waitForFunction(color =>
				getComputedStyle(document.querySelector(".chat-composer .stop")).backgroundColor === color &&
				getComputedStyle(document.querySelector(".inputbox.chat-composer")).borderTopColor === color, expected);
			await field.blur();
			await page.waitForTimeout(250);
			const composer = page.locator(".inputbox.chat-composer");
			assert.equal(await composer.evaluate(el => getComputedStyle(el).borderTopColor), expected);
			await field.fill(" ");
			await page.waitForTimeout(250);
			const emptyColor = await composer.evaluate(el => getComputedStyle(el).borderTopColor);
			assert.notEqual(emptyColor, expected);
			await field.fill("");
			await field.blur();
			await page.waitForTimeout(250);
			assert.equal(await composer.evaluate(el => getComputedStyle(el).borderTopColor), emptyColor);
		}
		const [weight, stroke] = await label.evaluate(el => {
			const style = getComputedStyle(el);
			return [style.fontWeight, style.webkitTextStrokeWidth];
		});
		assert.equal(weight, "400");
		assert.equal(stroke, "0px");
		await page.emulateMedia({ contrast: "more" });
		const [sample] = await contrastRatios(page, ".trailing-working .waiting-label", null, "color");
		assert(sample.ratio >= 4.5, JSON.stringify({ theme, ...sample }));
		await page.emulateMedia({ contrast: "no-preference" });
	}
	for (const reducedMotion of ["no-preference", "reduce"]) {
		await page.emulateMedia({ reducedMotion });
		const styles = [];
		for (const palette of ["lavender", "mint", "blue", "rose", "gray"]) {
			styles.push(await label.evaluate((el, color) => {
				document.documentElement.dataset.bubbleColor = color;
				const style = getComputedStyle(el);
				return [style.color, style.backgroundColor, style.backgroundImage, style.animationName];
			}, palette));
		}
		for (const style of styles) assert.deepEqual(style, styles[0], "Thinking colors must be independent of the bubble palette");
		assert.equal(styles[0][3], reducedMotion === "reduce" ? "none" : "chat-thinking-flow");
	}
	await page.emulateMedia({ forcedColors: "active" });
	assert.equal(await label.evaluate(el => getComputedStyle(el).backgroundImage), "none");
	await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "none" });
	// A persisted paragraph and an actively streaming paragraph both retain the cue.
	emit({ messages: [user], streamingMessage: answer });
	await working.filter({ hasText: "Thinking" }).waitFor();
	emit({ streamingMessage: { ...answer, content: [{ type: "text", text: "Now updating the domain model." }] } });
	await working.filter({ hasText: "Thinking" }).waitFor();
	mkdirSync("tests/scratch", { recursive: true });
	await page.screenshot({ path: "tests/scratch/working-after-text.png" });
	await page.setViewportSize({ width: 390, height: 844 });
	await working.waitFor();
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	await page.locator(".chat-composer textarea").fill("Follow up");
	assert.equal(await page.locator(".chat-composer .composer-action").count(), 1);
	assert(await page.locator(".chat-composer .stop").isEnabled());
	// Native settle/abort clears the indicator even when the final text stays on screen.
	emit({ isStreaming: false, messages: [user, answer], streamingMessage: null });
	await working.waitFor({ state: "detached" });
	emit({ isStreaming: true, messages: [user], streamingMessage: { id: "thinking", role: "assistant", content: [{ type: "thinking", thinking: "Checking constraints" }] } });
	await page.locator(".thinking.live").waitFor();
	assert.equal(await working.count(), 0, "visible thinking has its own progress cue");
	// Switching to an idle conversation must not inherit the old run's cue.
	emit({ conversationId: "other", isStreaming: false, messages: [user, answer], streamingMessage: null });
	await working.waitFor({ state: "detached" });
	assert.deepEqual(errors, []);
	console.log("PASS running persisted/streaming text keeps Thinking; settle, thinking and conversation switch clear it");
} finally {
	await browser?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true });
}
