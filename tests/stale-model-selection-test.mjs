import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

// Simulate an already-bound conversation after the available model list changed.
await withSnapshotBrowser([["web", 1360, "en"]], async ({ page, snapshot, sent, respond, emit }) => {
	const available = { type: "models", models: [{ id: "fixture/working", name: "Working model", provider: "fixture" }] };
	respond("list_models", () => emit(available));
	respond("omp_model_picker", m => emit({ type: "omp_model_picker_result", requestId: m.requestId, conversationId: m.conversationId,
		rows: [{ id: "working", name: "Working model", provider: "fixture" }], total: 1, recent: 0 }));
	respond("set_model", request => {
		if (request.modelId === "fixture/working") snapshot({ model: { id: "working", name: "Working model", provider: "fixture" } });
	});
	snapshot({ model: { id: "retired", name: "Retired fixture", provider: "fixture" } });
	emit(available);
	const picker = page.locator(".input-tools .chip-model-unavailable");
	await picker.waitFor();
	assert.match(await picker.innerText(), /Retired fixture/i);
	assert(await page.locator(".composer-model-warning").isVisible());
	const input = page.locator(".inputbox textarea").first();
	await input.fill("keep this draft");
	assert(await page.locator(".composer-action.send").first().isEnabled(), "a stale catalog cannot veto native input");
	assert.equal(await input.inputValue(), "keep this draft");
	await picker.click();
	await page.locator(".dd-menu-model .dd-item").filter({ hasText: "Working model" }).click();
	await picker.waitFor({ state: "detached" });
	assert(await page.locator(".composer-action.send").first().isEnabled());
	assert.equal(await page.evaluate(() => localStorage.getItem("pi-preferred-chat-model")), null);
	assert.deepEqual(sent.filter(m => m.type === "set_model").map(m => m.modelId), ["fixture/working"]);
	assert(!sent.some(m => m.type === "prompt"), "no automatic replay on model selection");
	assert.equal(await input.inputValue(), "keep this draft");
});
console.log("PASS stale model warning, OMP keeps admission authority, draft retained without replay");
