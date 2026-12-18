import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("settings", async c => {
	const skills = join(c.profile, "skills", "settings-example"), extensions = join(c.profile, "extensions");
	await Promise.all([skills, extensions].map(dir => mkdir(dir, { recursive: true })));
	await writeFile(join(skills, "SKILL.md"), "---\nname: settings-example\ndescription: Verify discovery\n---\nInspect this fixture.");
	await writeFile(join(extensions, "status.ts"), 'export default function(pi) { pi.registerCommand("fixture-status",{description:"Status",handler:async()=>{}}); }');
	let wire = await c.start();
	const prefs = async changes => {
		const at = wire.events.length;
		wire.send(changes ? { type: "set_settings", ...changes } : { type: "get_settings" });
		return wire.wait(() => wire.events.slice(at).find(e => e.type === "settings_state")?.settings, "display preferences");
	};
	wire.send({ type: "get_commands" });
	const commands = await wire.wait(() => wire.events.find(e => e.type === "slash_commands" &&
		e.commands.some(cmd => cmd.source === "skill" && cmd.name.includes("settings-example")))?.commands, "native skills");
	assert(commands.some(cmd => cmd.name === "fixture-status"));
	const first = await prefs();
	assert(first.effectiveSystemPrompt.length > 0);
	assert.equal(first.toolsWrap, false);
	assert.equal(first.thinkingWrap, false);
	for (const field of ["promptMode", "customSystemPrompt", "presets", "extensions", "skills"]) assert(!Object.hasOwn(first, field));
	const saved = await prefs({ thinkingWrap: true, toolsWrap: true, editResendNewSession: true, disabledPlugins: ["example"],
		// A legacy sender cannot replace Pi's system instructions.
		promptMode: "replace", customSystemPrompt: "HOST_OVERRIDE_SENTINEL" });
	assert.equal(saved.effectiveSystemPrompt, first.effectiveSystemPrompt);
	assert.equal(saved.toolsWrap, true);
	assert.equal(saved.thinkingWrap, true);
	assert.equal(saved.editResendNewSession, true);
	assert.deepEqual(saved.disabledPlugins, ["example"]);
	const merged = await prefs({ toolsWrap: false });
	assert.deepEqual(merged, { ...saved, toolsWrap: false });
	wire = await c.restart();
	const restored = await prefs();
	assert.equal(restored.runtimeId, wire.state.runtime.runtimeId);
	assert.notEqual(restored.runtimeId, merged.runtimeId, "restart creates a new Worker");
	assert.deepEqual(restored, { ...merged, runtimeId: restored.runtimeId });
	wire = await c.connect({ clientId: "other" });
	await wire.ready(c.model);
	assert.equal((await prefs()).thinkingWrap, false);
	c.evidence.push("native resources and prompt, partial preference updates, isolation and restart");
}, { noRequests: true });
