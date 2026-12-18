import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("the CLI can ask for project trust before its extensions finish binding", async c => {
	mkdirSync(join(c.cwd, ".pi", "skills"), { recursive: true });
	const wire = await c.start({ settings: { quietStartup: true, lastChangelogVersion: "1.10.0" } });
	const output = () => stripVTControlCharacters(wire.events.filter(m => m.type === "omp_tui_output").map(m => m.data).join(""));
	wire.send({ type: "omp_tui", action: "open", conversationId: wire.id });
	try {
		await wire.wait(() => output().includes("Trust project folder?") || wire.events.some(e => e.type === "notice" && e.level === "error"), "native trust prompt", 12000);
		assert.match(output(), /Trust project folder\?/);
	} catch (error) { console.error(output().slice(-1250), wire.state.runtime); throw error; }
	assert(wire.state.runtime.tui);
	const generation = wire.state.runtime.runtimeId;
	const command = (action, data) => wire.send({ type: "omp_tui", action, generation, conversationId: wire.id, data });
	command("replay");
	await wire.wait(() => wire.events.some(m => m.type === "omp_tui_output" && m.reset && m.data.includes("Trust project folder?")), "trust prompt visible to terminal", 3000);
	command("input", "\x1b");
	await wire.wait(() => wire.state.runtime.tui === "active" && output().toLowerCase().includes("fixture"), "project trust declined");
	assert.equal(wire.state.runtime.runtimeId, generation);
	command("close");
	await wire.wait(() => !wire.state.runtime.tui && wire.state.runtime.runtimeId, "back from CLI");
}, { noRequests: true });
