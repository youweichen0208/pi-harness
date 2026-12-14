import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { textOf } from "./lib/omp-workbench.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";
import { interaction, settings } from "./lib/omp-interactive.mjs";

await offlineCase("native-precise", async c => {
	const w = await c.start({ settings });
	const ui = () => w.state.omp.interactive;
	await w.submit("/precise");
	await w.wait(() => ui()?.modes.precise === "active", "Precise enabled", 10000);
	await interaction(w, { kind: "mode", mode: "plan", action: "enter" }, false);
	assert.equal(ui().modes.precise, "active");
	await w.submit("/precise");
	await w.wait(() => !ui() && w.state.omp.ready, "normal chat restored");
	assert.equal(w.messages.length, 0);
}, { noRequests: true });

await offlineCase("precise-keeps-goal", async c => {
	const w = await c.start({ settings: { ...settings, goal: { enabled: true } } });
	w.send({ type: "omp_goal", conversationId: w.id, op: "create", objective: "Keep this goal active" });
	await w.wait(() => w.activity.goal?.status === "active", "RPC goal");
	const id = w.activity.goal.id;
	for (const status of ["active", "paused"]) {
		if (status === "paused") {
			w.send({ type: "omp_goal", conversationId: w.id, op: "pause" });
			await w.wait(() => w.activity.goal?.status === "paused", "paused goal");
		}
		await interaction(w, { kind: "mode", mode: "precise", action: "enter" }, false);
		const requestId = randomUUID();
		const result = await w.request({ type: "prompt", requestId, text: "/precise task" },
			e => e.type === "prompt_result" && e.requestId === requestId && e.receipt !== "processing");
		assert.equal(result.receipt, "rejected");
		assert(!w.state.omp.interactive);
		assert.equal(w.activity.goal.id, id);
		assert.equal(w.activity.goal.status, status);
	}
}, { noRequests: true });

await offlineCase("native-precise-task", async c => {
	// OMP may run its own follow-up checks and session title requests.
	// Verify the user's original task appears as one turn, without replay.
	c.reply = () => "The requested change is complete.";
	const w = await c.start({ settings });
	const task = "Return a short completion message";
	await w.submit("/precise " + task);
	await w.wait(() => !w.state.isStreaming && w.messages.some(m => m.role === "assistant" &&
		textOf(m).includes("requested change is complete")), "Precise task");
	assert.equal(w.state.omp.interactive.modes.precise, "active");
	await w.submit("/precise");
	await w.wait(() => !w.state.omp.interactive && w.state.omp.ready, "return after Precise task");
	assert.deepEqual(w.messages.filter(m => m.role === "user").map(textOf), [task]);
});

await offlineCase("empty-preset-selector", async c => {
	const w = await c.start({ settings });
	await w.submit("/modelpreset");
	await w.wait(() => w.events.some(e => e.type === "notice" && e.text.includes("/modelpreset save")), "empty preset guidance", 5000);
	await w.wait(() => !w.state.omp.interactive && w.state.omp.ready, "empty selector returns to Normal");
}, { noRequests: true });

await offlineCase("native-preset-selector", async c => {
	// A temporary effort change is not a preset default. Use a real role and
	// a different default to prove selection reaches the rebound RPC session.
	const beta = { modelRoles: { default: "probe/fixture-second" }, defaultThinkingLevel: "low" };
	const w = await c.start({ settings: { ...settings, modelPresets: { "beta review": beta } }, cycleModels: true });
	const normal = () => w.wait(() => !w.state.omp.interactive && w.state.omp.ready, "ordinary chat after preset", 10000);
	await w.submit("/modelpreset save alpha");
	await w.submit("/modelpreset switch alpha");
	await w.submit("/modelpreset");
	const panel = await w.wait(() => w.state.omp.interactive?.panel, "native preset selector", 10000);
	assert(panel.presets?.close);
	assert(panel.controls.some(item => item.label === "alpha" && item.selected));
	const betaRow = panel.controls.find(item => item.label === "beta review");
	assert(betaRow);
	const choose = (panel, id) => ({ kind: "control", id, revision: panel.revision });
	await interaction(w, choose(panel, betaRow.id));
	await normal();
	const confirmations = () => w.events.filter(e => e.type === "notice" && e.text.includes('Switched to preset "beta review"'));
	assert.equal(confirmations().length, 1, "one native switch confirmation before returning to Normal");
	assert.equal(w.state.model.id, "fixture-second");
	assert.equal(w.state.thinkingLevel, "low");
	await w.submit("/modelpreset");
	const next = await w.wait(() => w.state.omp.interactive?.panel, "reopened preset selector");
	assert(next.controls.some(item => item.label === "beta review" && item.selected));
	assert(next.presets.clear);
	await interaction(w, choose(next, next.presets.clear));
	await normal();
	assert.equal(w.state.model.id, "fixture");
	assert.equal(w.state.thinkingLevel, "high");
	await w.submit("/modelpreset");
	const cleared = await w.wait(() => w.state.omp.interactive?.panel, "selector after clear");
	assert(!cleared.presets.clear);
	assert(!cleared.controls.some(item => item.selected));
	await interaction(w, choose(cleared, cleared.presets.close));
	await normal();
	assert.equal(confirmations().length, 1);
	await w.submit("/precise");
	await w.submit("/modelpreset");
	const nested = await w.wait(() => w.state.omp.interactive?.panel, "preset in Precise");
	const generation = w.state.omp.interactive.generation;
	await interaction(w, choose(nested, nested.presets.close));
	assert.equal(w.state.omp.interactive.modes.precise, "active");
	await w.submit("/modelpreset");
	const reopened = await w.wait(() => w.state.omp.interactive?.panel, "presets reopened in Precise");
	await interaction(w, choose(nested, nested.presets.close), false);
	await interaction(w, choose(reopened, reopened.controls.find(item => item.label === "beta review").id));
	await w.wait(() => w.state.model.id === "fixture-second" && w.state.thinkingLevel === "low", "native selection in Precise");
	assert.equal(w.state.omp.interactive.generation, generation);
	assert.equal(w.state.omp.interactive.modes.precise, "active");
	await w.submit("/precise");
	await normal();
	assert.equal(w.state.model.id, "fixture-second");
	assert.equal(w.state.thinkingLevel, "low");
}, { noRequests: true });
