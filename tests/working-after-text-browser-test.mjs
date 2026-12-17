import assert from "node:assert/strict";
import { contrastRatios } from "./lib/contrast.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

const user = { id: "user", role: "user", content: [{ type: "text", text: "Update the domain model" }] };
const answer = { id: "answer", role: "assistant", content: [{ type: "text", text: "Migration is valid. Now the domain model change." }] };
await withSnapshotBrowser([["web", 1280, "en"]], async ({ page, snapshot }) => {
	await page.emulateMedia({ reducedMotion: "no-preference" });
	let overrides = { messages: [user, answer], isStreaming: true, streamingMessage: null };
	const emit = patch => snapshot(overrides = { ...overrides, ...patch });
	emit({});
	const working = page.locator(".trailing-working .waiting-indicator");
	await working.filter({ hasText: "Thinking" }).waitFor();
	assert.equal(await working.locator(".waiting-brand").count(), 0);
	const label = working.locator(".waiting-label");
	// Sample pixels on the real waiting label. One cycle consists of two
	// alternating runs. A repeated frame would reveal a static indicator.
	const frames = [];
	for (const fraction of [0, 0.25, 0.5, 0.75, 2]) {
		await label.evaluate((el, fraction) => {
			const [flow] = el.getAnimations();
			flow.pause();
			flow.currentTime = Number(flow.effect.getTiming().duration) * fraction;
		}, fraction);
		frames.push(await label.screenshot());
	}
	assert.equal(new Set(frames.slice(0, 4).map(frame => frame.toString("base64"))).size, 4);
	assert(frames[0].equals(frames[4]), "the highlight should loop without jumping");
	await page.emulateMedia({ reducedMotion: "reduce" });
	for (const theme of ["light", "dark"]) {
		await page.evaluate(theme => {
			document.documentElement.dataset.appearance = theme;
			document.documentElement.dataset.theme = theme === "dark" ? "graphite" : "warm";
		}, theme);
		const stop = page.locator(".chat-composer .composer-action.stop");
		assert.deepEqual(await stop.evaluate(el => [el.offsetWidth, el.offsetHeight]), [32, 32]);
		const field = page.locator(".chat-composer textarea");
		const composer = page.locator(".inputbox.chat-composer");
		const border = () => composer.evaluate(el => getComputedStyle(el).borderTopColor);
		await field.blur();
		const idle = await border();
		await field.fill("draft");
		const focused = await border();
		assert.equal(focused, idle, "Typing keeps the light composer rim in both themes");
		assert(await field.evaluate(el => el === document.activeElement));
		const outline = () => composer.evaluate(el => getComputedStyle(el).outlineStyle);
		assert.equal(await outline(), "none");
		await page.emulateMedia({ contrast: "more" });
		assert.equal(await outline(), "solid", "Higher contrast preserves a visible keyboard focus indicator");
		await page.emulateMedia({ contrast: "no-preference" });
		const color = await stop.evaluate(el => getComputedStyle(el).backgroundColor);
		for (const palette of ["paper", "lavender", "blue", "mint", "rose", "gray"]) {
			await page.evaluate(palette => { document.documentElement.dataset.bubbleColor = palette; }, palette);
			assert.equal(await stop.evaluate(el => getComputedStyle(el).backgroundColor), color);
			assert.equal(await border(), focused, "Changing bubble color does not change focus");
			await field.fill(" ");
			assert.equal(await page.locator(".chat-composer .send").count(), 0);
			await field.fill("");
			await field.blur();
			assert.equal(await border(), idle);
			await field.fill("draft");
		}
		await field.fill("");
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
		await label.evaluate(el => el.getAnimations().forEach(animation => { animation.pause(); animation.currentTime = 0; }));
		const styles = [];
		for (const palette of ["lavender", "mint", "blue", "rose", "gray"]) {
			styles.push(await label.evaluate((el, color) => {
				document.documentElement.dataset.bubbleColor = color;
				const style = getComputedStyle(el);
				return [style.color, style.backgroundColor, style.backgroundImage, style.animationName];
			}, palette));
		}
		for (const style of styles) assert.deepEqual(style, styles[0], "Thinking colors must be independent of the bubble palette");
		assert.equal(styles[0][3], reducedMotion === "reduce" ? "none" : "work-breathe");
	}
	await page.emulateMedia({ forcedColors: "active" });
	assert.equal(await label.evaluate(el => getComputedStyle(el).backgroundImage), "none");
	await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "none" });
	// A persisted paragraph and an actively streaming paragraph both retain the cue.
	emit({ messages: [user], streamingMessage: answer });
	await working.filter({ hasText: "Thinking" }).waitFor();
	emit({ streamingMessage: { ...answer, content: [{ type: "text", text: "Now updating the domain model." }] } });
	await working.filter({ hasText: "Thinking" }).waitFor();
	await page.setViewportSize({ width: 390, height: 844 });
	await working.waitFor();
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	await page.locator(".chat-composer textarea").fill("Follow up");
	assert.equal(await page.locator(".chat-composer .composer-action").count(), 2);
	assert(await page.locator(".chat-composer .send").isEnabled());
	assert(await page.locator(".chat-composer .stop").isEnabled());
	// Native settle/abort clears the indicator even when the final text stays on screen.
	emit({ isStreaming: false, messages: [user, answer], streamingMessage: null });
	await working.waitFor({ state: "detached" });
	emit({ isStreaming: true, messages: [user], streamingMessage: { id: "thinking", role: "assistant", content: [{ type: "thinking", thinking: "Checking constraints" }] } });
	await page.locator(".execution-thinking[data-live]").waitFor();
	assert.equal(await working.count(), 0, "visible thinking has its own progress cue");
	for (const block of [
		{ type: "thinking", thinking: "" },
		{ type: "thinking", thinking: "hidden", displaySummary: "Checking the project" },
		{ type: "thinking", thinking: "hidden", redacted: true },
	]) {
		emit({ streamingMessage: { id: "thinking", role: "assistant", content: [block] } });
		await page.waitForTimeout(350); // Exceed the intentional 300 ms delay for silent gaps.
		assert.equal(await working.count(), 0, "No duplicate thinking cue");
		assert.equal(await page.locator(".execution-thinking").count(), 1);
		assert.doesNotMatch(await page.locator(".execution-thinking").innerText(), /hidden/);
	}
	assert(await page.locator(".execution-thinking button").isDisabled());
	// Switching to an idle conversation must not inherit the old run's cue.
	emit({ conversationId: "other", isStreaming: false, messages: [user, answer], streamingMessage: null });
	await page.locator(".execution-thinking").waitFor({ state: "detached" });
	await working.waitFor({ state: "detached" });
});
console.log("PASS waiting after text, visual loop, themes, reduced motion, redaction, native settlement and conversation isolation");
