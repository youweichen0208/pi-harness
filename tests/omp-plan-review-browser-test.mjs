import assert from "node:assert/strict";
import { contrastRatios } from "./lib/contrast.mjs";
import { projectedOmp, withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

// A long plan with nested and repeated headings. Only the UI projection is
// exercised here. Native resolution and session changes run in omp-interactive.
await withSnapshotBrowser([["web", 1280, "zh"], ["web", 390, "en", "graphite"]], async ({ page, base, emit, sent, respond, width }) => {
	const card = page.locator(".omp-plan-card");
	const body = card.locator(".omp-plan-body");
	const title = "Review the workspace and session lifecycle";
	const text = Array.from({ length: 8 }, (_, i) => [
		"## Section " + (i + 1), "> ### Quoted heading", "Review `server/omp/workbench.ts`. ".repeat(20),
		"### Checks", "- Verify the plan stays visible.\n- " + "a".repeat(85),
	].join("\n\n")).join("\n\n");
	const review = {
		id: "test-plan", revision: 2, title, text, commentable: true, editable: true, comments: [], tiers: [],
		options: ["execute", "compact", "keep", "refine", "save"].map(id => ({ id, label: id, disabled: false })),
	};
	const changes = () => sent.filter(m => m.type === "omp_interaction");
	const approval = Promise.withResolvers();
	respond("omp_interaction", ({ action, requestId, conversationId }) => {
		if (action.action === "tier") emit({ type: "omp_interaction_result", requestId, conversationId, ok: false, error: "Test model unavailable" });
		else approval.resolve(action);
	});
	let rev = base.rev + 1;
	const show = patch => emit({ type: "snapshot", state: {
		...base, rev: ++rev, messages: [], streamingMessage: null, isStreaming: false,
		omp: { ...projectedOmp(base), interactive: { phase: "ready", generation: "test", modes: { plan: "active" }, review: { ...review, ...patch } } },
	} });
	show({});
	await card.waitFor();
	await page.evaluate(() => document.fonts.ready);
	for (const [w, h] of [[320, 568], [1280, 700], [844, 390], [640, 475], [width, 880]]) {
		await page.setViewportSize({ width: w, height: h });
		const bounds = await card.evaluate(el => {
			const area = el.closest(".messages").getBoundingClientRect();
			const header = el.querySelector(".omp-native-head").getBoundingClientRect();
			const submit = el.querySelector(".omp-plan-submit").getBoundingClientRect();
			const reader = el.querySelector(".omp-plan-body");
			return { top: header.top - area.top, bottom: Math.min(area.bottom, el.getBoundingClientRect().bottom) - submit.bottom, height: reader.clientHeight,
				overflow: Math.max(...[el, reader, el.querySelector(".omp-plan-toc")].map(n => n.scrollWidth - n.clientWidth)) };
		});
		assert(bounds.top >= -1 && bounds.bottom >= -1 && bounds.height >= (h < 500 ? 54 : 80) && bounds.overflow <= 1, JSON.stringify({ w, h, bounds }));
	}
	for (const { text, ratio } of await contrastRatios(page, ".omp-plan-choices span, .omp-plan-context p, .omp-plan-submit, .omp-plan-progress")) {
		assert(ratio >= 4.5, JSON.stringify({ text, ratio }));
	}
	const outline = card.locator(".omp-plan-toc");
	const trigger = outline.locator(".chip");
	await trigger.click();
	const items = outline.locator(".dd-item");
	assert.equal(await items.count(), 16, "a quoted heading is not a chapter");
	await items.filter({ hasText: "Section 5" }).click();
	await page.waitForFunction(() => document.querySelector(".omp-plan-toc .chip")?.textContent.includes("Section 5"));
	assert(await body.evaluate(el => Math.abs(el.querySelectorAll(".md > h2")[4].getBoundingClientRect().top - el.getBoundingClientRect().top) < 28));
	await outline.locator(".omp-plan-next").click();
	assert.match(await trigger.innerText(), /Checks/);
	await outline.locator(".omp-plan-prev").click();
	assert.match(await trigger.innerText(), /Section 5/);
	await trigger.press("Enter");
	await page.waitForFunction(() => document.activeElement?.getAttribute("aria-current") === "true");
	await page.keyboard.press("Escape");
	assert(await trigger.evaluate(el => el === document.activeElement));
	const reading = await body.evaluate(el => ({ scroll: el.scrollTop, height: el.clientHeight }));
	await card.locator(".omp-native-head button").first().click();
	const editor = card.locator(".omp-plan-source");
	assert(await editor.evaluate(el => el.clientHeight) >= reading.height - 1);
	await card.locator("footer button").first().click();
	assert(await body.evaluate((el, top) => Math.abs(el.scrollTop - top) <= 1, reading.scroll));
	assert.match(await trigger.innerText(), /Section 5/);
	await body.evaluate(el => { el.scrollTop = 0; });
	await page.waitForFunction(() => document.querySelector(".omp-plan-toc .chip")?.textContent.includes("Section 1"));
	const radios = card.getByRole("radio");
	assert.equal(await radios.count(), 3);
	assert(await radios.first().isChecked());
	const hint = card.locator(".omp-plan-context p");
	const original = await hint.textContent();
	await radios.first().press("ArrowRight");
	assert(await radios.nth(1).isChecked());
	assert.notEqual(await hint.textContent(), original);
	assert.equal(changes().length, 0, "browsing or choosing context cannot approve a plan");
	await card.locator(".omp-plan-feedback").fill("One more step");
	assert.equal(await radios.count(), 0);
	await card.locator(".omp-plan-feedback").fill("");
	assert(await radios.nth(1).isChecked(), "editing feedback keeps the context choice");
	show({ revision: 3, comments: [{ id: "first", quote: "Review", note: "First comment" }] });
	await card.locator(".omp-plan-notes").waitFor();
	const passage = body.locator(".md > p").first();
	for (let attempt = 0; attempt < 2; attempt++) {
		await passage.selectText();
		await passage.dispatchEvent("mouseup");
		const note = card.locator(".omp-plan-feedback");
		assert.equal(await note.inputValue(), "", "a canceled note never becomes hidden feedback");
		await note.fill("Discard this comment");
		await card.locator("footer > .omp-plan-note .icon-btn").click();
		assert.equal(await note.count(), 0);
	}
	assert.equal(changes().length, 0);
	const submit = card.locator(".omp-plan-submit");
	show({ revision: 4, options: review.options.map(o => ({ ...o, disabled: true })) });
	await page.waitForFunction(() => document.querySelector('.omp-plan-card input[value="keep"]')?.disabled);
	assert(await submit.isDisabled());
	assert.equal(await card.locator("input:checked").count(), 0);
	const tiers = [{ role: "default", model: "Main model", provider: "test" }, { role: "fast", model: "Long model name ".repeat(10), provider: "test" }];
	show({ revision: 5, tiers, selectedTier: "default", options: review.options.map(o => ({ ...o, disabled: o.id === "compact" })) });
	const model = card.locator("footer .omp-plan-picker");
	await model.waitFor();
	await page.waitForFunction(() => document.querySelector('.omp-plan-card input[value="compact"]')?.disabled);
	assert(await radios.first().isChecked());
	await model.locator(".chip").click();
	const menu = model.locator(".dd-menu");
	const rect = await menu.boundingBox();
	assert(rect && rect.x >= 0 && rect.x + rect.width <= width + 1);
	await model.locator(".dd-item").last().click();
	await card.getByRole("alert").filter({ hasText: "Test model unavailable" }).waitFor();
	assert.deepEqual(changes().map(m => m.action.action), ["tier"]);
	assert.equal(changes()[0].action.role, "fast");
	await radios.last().check();
	await submit.click();
	await page.waitForFunction(() => document.querySelector(".omp-plan-submit").disabled);
	assert.deepEqual(await approval.promise, { kind: "review", reviewId: review.id, revision: 5, action: "keep", role: "default" });
	assert.equal(changes().length, 2);
	assert(await radios.first().isDisabled());
});
console.log("PASS plan sections, responsive review, keyboard context choices and explicit approval");
