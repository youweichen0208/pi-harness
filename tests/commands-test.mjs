// Commands in .pi/commands.json belong to the Harness terminal, independently of OMP slash commands.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("project-commands", async c => {
	const second = join(c.cwd, "..", "second");
	for (const [cwd, name] of [[c.cwd, "cmd-A"], [second, "cmd-B"]]) {
		await mkdir(join(cwd, ".pi"), { recursive: true });
		await writeFile(join(cwd, ".pi", "commands.json"), JSON.stringify({ commands: [{ name, command: "echo " + name }] }));
	}
	const wire = await c.start();
	for (const [cwd, name] of [[c.cwd, "cmd-A"], [second, "cmd-B"], [c.cwd, "cmd-A"]]) {
		if (wire.state.cwd !== cwd) await wire.selectWorkspace(cwd);
		const reply = await wire.request({ type: "list_commands" }, e => e.type === "commands" && e.cwd === cwd);
		assert.equal(reply.path, join(cwd, ".pi", "commands.json"));
		assert.deepEqual(reply.commands, [{ name, command: "echo " + name }]);
	}
}, { noRequests: true });
