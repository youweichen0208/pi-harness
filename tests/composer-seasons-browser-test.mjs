import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";
import { openRuntimeSettings } from "./lib/workbench-navigation.mjs";

const output = process.env.PI_RENDER_OUTPUT;
if (output) await mkdir(output, { recursive: true });

async function checkWinter(scene) {
	const art = await scene.evaluate(el => {
		const [bank, sky] = el.querySelectorAll("canvas");
		const outside = sky.getBoundingClientRect().bottom <= el.getBoundingClientRect().top;
		const { width, height } = sky;
		const dpr = height / sky.getBoundingClientRect().height;
		const ctx = bank.getContext("2d");
		const alpha = (x, y, w, h) => ctx.getImageData(x, y, w, h).data.filter((_, i) => i % 4 === 3);
		const snow = alpha(width * .1, height - Math.round(7 * dpr), width * .8, 1);
		const above = alpha(width * .4, 0, width * .2, height - Math.ceil(20 * dpr));
		const depth = bank.height - height;
		const aligned = Math.abs(bank.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom) < 1;
		const corners = depth > 0 && [0, 1].every(right => {
			const samples = alpha(right * width * .75, height + (1 - right) * depth / 2, width / 4, depth / 2);
			return samples.some(a => a > 30) && samples.every(a => a < 160);
		});
		const clear = depth > 0 && !alpha(width * .4, height, width * .2, depth).some(Boolean);
		const pixels = sky.getContext("2d").getImageData(0, 0, width, height).data;
		const colors = new Set(["blue", "coral", "gold"].map(name =>
			parseInt(getComputedStyle(el).getPropertyValue("--wordmark-" + name).trim().slice(1), 16)));
		for (let i = 0; i < pixels.length; i += 4) {
			if (pixels[i + 3] === 255) colors.delete((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
		}
		return { outside, continuous: snow.every(a => a === 255), open: !above.some(Boolean), aligned, corners, clear, missing: colors.size };
	});
	assert(art.outside, "falling snow stays above the editor");
	assert(art.continuous, "a continuous strip of snow joins the pines and the Pi mark");
	assert(art.open, "the sky above the middle of the snowbank stays open");
	assert(art.aligned, "frost follows the lower rim as the draft grows");
	assert(art.corners, "subtle ice crystals reach both opposite corners of the field");
	assert(art.clear, "the middle of the draft stays free of decoration");
	assert.equal(art.missing, 0, "the still scene contains the complete tricolor Pi mark");
}

// Measure the static grove with the last reply's actions in place. Falling
// snow lives on the other canvas and must not count as branch detail.
async function checkPines(page, scene, snapshot) {
	snapshot({ messages: Array.from({ length: 20 }, (_, i) => ({
		id: String(i), entryId: String(i), role: i % 2 ? "assistant" : "user",
		content: [{ type: "text", text: i % 2 ? "Yes." : "Snow?" }],
	})) });
	const icons = page.locator(".reply-actions.last button svg");
	await icons.nth(2).waitFor();
	await page.locator(".messages:visible").first().evaluate(el => { el.scrollTop = el.scrollHeight; });
	const bottom = await icons.evaluateAll(nodes => Math.max(...nodes.map(node => node.getBoundingClientRect().bottom)));
	const grove = await scene.evaluate(el => {
		const [bank, sky] = el.querySelectorAll("canvas");
		const dpr = sky.height / sky.getBoundingClientRect().height;
		const stride = Math.round(140 * dpr);
		const pixels = bank.getContext("2d").getImageData(0, 0, stride, sky.height - Math.round(16 * dpr)).data;
		const alpha = pixels.filter((_, i) => i % 4 === 3);
		const first = Math.floor(alpha.findIndex(Boolean) / stride);
		const top = bank.getBoundingClientRect().top + first / dpr;
		// At 2x, a scaled-up sprite would repeat both rows of every CSS pixel.
		let steps = 0;
		for (let i = 0; i + stride < alpha.length; i += 2 * stride) {
			if (alpha.subarray(i, i + stride).some((a, x) => a !== alpha[i + stride + x])) steps++;
		}
		return { top, dpr, steps };
	});
	assert(grove.top > bottom, "pine tips clear the last reply's actions");
	if (grove.dpr === 2) assert(grove.steps >= 5, `pine branches resolve fine steps at 2x (got ${grove.steps} rows)`);
}

await withSnapshotBrowser([
	["darwin", 1440, "zh", "warm", 2], ["win32", 1000, "en", "graphite"],
	["win32", 1152, "zh", "warm", 1.25], ["web", 320, "zh"],
], async ({ page, width, lang, sent, snapshot }) => {
	const field = page.locator(".inputbar textarea:visible");
	const scene = page.locator(".inputbox .composer-scene:visible");
	const box = page.locator(".inputbox:visible");
	await scene.waitFor();
	const before = await field.boundingBox();
	const sky = () => scene.locator(".season-sky").evaluate(el => el.toDataURL());
	const pause = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 180)));
	const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	const seasons = ["spring", "summer", "autumn", "winter"];
	const art = new Set();
	for (const [index, name] of seasons.entries()) {
		await page.clock.setFixedTime(new Date(2026, index * 3 + 2, 10, 12));
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await page.locator(`.inputbox .composer-scene[data-season="${name}"]:visible`).waitFor();
		await paint();
		assert.equal(await scene.getAttribute("aria-hidden"), "true");
		assert.equal(await scene.evaluate(el => getComputedStyle(el).pointerEvents), "none");
		const rim = scene.locator("canvas").first();
		const alpha = await rim.evaluate(canvas => {
			const ctx = canvas.getContext("2d");
			const host = canvas.parentElement;
			const height = host.dataset.season === "winter" ? host.querySelector(".season-sky").height : canvas.height;
			const pixels = ctx.getImageData(0, 0, canvas.width, height).data.filter((v, i) => i % 4 === 3 && v > 0);
			return { count: pixels.length, solid: pixels.every(v => v === 255) };
		});
		assert(alpha.count > 400, "the static scenery has visible content");
		if (name === "winter") {
			assert(alpha.solid, "adjacent winter tiles have no translucent seams, including at fractional display scales");
			await checkWinter(scene);
		}
		art.add(createHash("sha256").update(await rim.evaluate(canvas => canvas.toDataURL())).digest("hex"));
		assert.deepEqual(await field.boundingBox(), before);
		const still = await sky();
		await pause();
		assert.equal(still === await sky(), true, "system reduced motion leaves a static scene");
		if (output) {
			const b = await box.boundingBox();
			await page.screenshot({ clip: { x: b.x - 9, width: b.width + 18, y: b.y - 84, height: b.height + 92 }, path: join(output, `${name}-${width}.png`) });
		}
		await page.emulateMedia({ reducedMotion: "no-preference" });
		await page.waitForFunction(old => document.querySelector(".main-composer .season-sky").toDataURL() !== old, still);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await paint();
		if (name === "winter") {
			// Media-query changes can reach the renderer a frame after the emulation call.
			await pause();
			await checkWinter(scene);
			const paused = await sky();
			await pause();
			assert.equal(paused === await sky(), true, "switching to reduced motion stops the snow");
		}
	}
	assert.equal(art.size, 4);
	await checkPines(page, scene, snapshot);
	await field.fill("多行草稿\n".repeat(5));
	await paint();
	assert((await field.boundingBox()).height > before.height);
	await checkWinter(scene);
	await field.fill("保留中文草稿 · draft");
	await field.click();
	assert(await field.evaluate(el => el === document.activeElement));
	await page.locator(".inputbox .btn.send:visible").click({ trial: true });
	const settings = await openRuntimeSettings(page);
	await settings.getByRole("button", { name: lang === "zh" ? "外观" : "Appearance", exact: true }).click();
	const options = settings.locator(".scene-options button");
	await options.last().click();
	await scene.waitFor({ state: "detached" });
	assert.equal(await page.evaluate(() => localStorage.getItem("pi-harness:composer-season")), "off");
	assert.deepEqual(await field.boundingBox(), before);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await options.nth(1).click();
	await scene.waitFor();
	await paint();
	const still = await sky();
	await pause();
	assert.equal(still === await sky(), true, "static preference stops the particles");
	await options.first().click();
	await page.keyboard.press("Escape");
	await settings.waitFor({ state: "hidden" });
	await page.waitForFunction(old => document.querySelector(".main-composer .season-sky").toDataURL() !== old, still);
	snapshot({ queue: { steering: [], followUp: ["pending"] }, isStreaming: true });
	await page.locator(".composer-queue").waitFor();
	await scene.locator(".season-sky").waitFor({ state: "hidden" });
	assert(await scene.locator("canvas").first().isVisible(), "stacked controls leave the frost inside the field visible");
	snapshot({ queue: { steering: [], followUp: [] }, isStreaming: false });
	await scene.locator(".season-sky").waitFor();
	assert.equal(await field.inputValue(), "保留中文草稿 · draft");
	assert(!sent.some(m => m.type === "prompt"));
	console.log("PASS local seasons, distinct animated art, motion preferences and untouched draft at " + width + "px");
});
