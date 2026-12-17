import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openRuntimeSettings } from "./lib/workbench-navigation.mjs";

const output = process.env.PI_RENDER_OUTPUT;
if (output) await mkdir(output, { recursive: true });

async function checkWinter(scene) {
	const art = await scene.evaluate(el => {
		const [bank, sky] = el.querySelectorAll("canvas");
		const outside = [bank, sky].every(c => c.getBoundingClientRect().bottom <= el.getBoundingClientRect().top);
		const { width, height } = bank;
		const center = bank.getContext("2d").getImageData(width * .4, 0, width * .2, height);
		const pixels = sky.getContext("2d").getImageData(0, 0, width, height).data;
		const colors = new Set(["blue", "coral", "gold"].map(name =>
			parseInt(getComputedStyle(el).getPropertyValue("--wordmark-" + name).trim().slice(1), 16)));
		for (let i = 0; i < pixels.length; i += 4) {
			if (pixels[i + 3] === 255) colors.delete((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
		}
		return { outside, open: !center.data.some(Boolean), missing: colors.size };
	});
	assert(art.outside, "winter decoration never paints inside the draft");
	assert(art.open, "the snowbanks leave a clear middle");
	assert.equal(art.missing, 0, "the still scene contains the complete tricolor Pi mark");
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
			const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data.filter((v, i) => i % 4 === 3 && v > 0);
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
	snapshot({ queue: { steering: [], followUp: [] }, isStreaming: false });
	await scene.locator(".season-sky").waitFor();
	assert.equal(await field.inputValue(), "保留中文草稿 · draft");
	assert(!sent.some(m => m.type === "prompt"));
	console.log("PASS local seasons, distinct animated art, motion preferences and untouched draft at " + width + "px");
});
