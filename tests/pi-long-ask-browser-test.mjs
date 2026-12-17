import assert from "node:assert/strict";
import { join } from "node:path";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";

// Reconnect with the active question well beyond the first screen of tabs.
const layouts = [["web", 1320, "zh"], ["darwin", 850, "en"], ["web", 390, "en"], ["web", 320, "zh", "graphite"]];
await withSnapshotBrowser(layouts, async ({ page, emit, base, respond, sent, width, lang }) => {
	const card = page.locator(".omp-ask-card");
	const current = card.locator('[aria-current="step"]');
	const nav = card.locator("nav");
	const reader = card.locator(".omp-ask-body");
	const steps = Array.from({ length: 32 }, (_, i) => ({ id: "q-" + i, label: "Milestone " + (i + 1), kind: "item" }));
	const options = Array.from({ length: 30 }, (_, i) => ({
		id: "o-" + i, label: "Check " + (i + 1) + ": " + "review/files/".repeat(16),
		kind: "toggle", selected: i === 3,
	}));
	let rev = base.rev;
	function show(index) {
		const panel = {
			title: "Ask", revision: ++rev,
			text: "", controls: [],
			form: { id: "ask", index, questions: steps.map((step, i) => ({
				title: step.label, context: "Choose which files belong to this release.", multi: true,
				options: options.map(option => option.label), notes: {},
				selected: i === index ? options.flatMap((choice, i) => choice.selected ? [i] : []) : i < 18 ? [0] : [],
			})) },
		};
		emit({ type: "snapshot", state: {
			...base, rev, messages: [], isStreaming: false, streamingMessage: null,
			plan: { phase: "ready", generation: "demo", modes: { plan: "active" }, panel },
		} });
	}
	respond("omp_interaction", ({ requestId, action, conversationId }) => {
		assert.equal(action.revision, rev);
		emit({ type: "omp_interaction_result", requestId, conversationId, ok: true });
		if (action.id.startsWith("ask/step:")) show(Number(action.id.split(":")[1]));
		else {
			assert.equal(action.id, "ask/option:29");
			options.at(-1).selected = true;
			show(26);
		}
	});
	show(26);
	await card.waitFor();
	await page.evaluate(() => document.fonts.ready);
	for (const [w, h] of [[width, 810], [320, 568], [width, 810]]) {
		await page.setViewportSize({ width: w, height: h });
		await page.waitForFunction(() => {
			const active = document.querySelector(".omp-ask-step[aria-current]");
			const row = active.parentElement.getBoundingClientRect(), tab = active.getBoundingClientRect();
			return tab.left >= row.left - 1 && tab.right <= row.right + 1;
		}, null, { timeout: 2500 });
		assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		assert(await reader.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight > el.clientHeight));
		assert(await card.locator(".omp-ask-actions .primary").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
	}
	assert.equal(await current.innerText(), "27");
	const last = card.locator(".omp-ask-option").nth(29);
	await last.click();
	await card.locator('.omp-ask-option[aria-pressed=true]').last().filter({ hasText: "Check 30" }).waitFor();
	assert(await reader.evaluate(el => el.scrollTop > 0), "choosing an option keeps its position");
	await nav.getByRole("button", { name: "Milestone 28", exact: true }).click();
	await reader.getByText("Milestone 28", { exact: true }).waitFor();
	assert.equal(await reader.evaluate(el => el.scrollTop), 0);
	assert.deepEqual(sent.filter(m => m.type === "omp_interaction").map(m => m.action.id), ["ask/option:29", "ask/step:27"]);
	if (process.env.PI_UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.PI_UI_EVIDENCE_DIR, `ask-${width}.png`) });
	console.log("PASS long Ask", lang, width);
});
