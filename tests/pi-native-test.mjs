import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { offlineCase } from "./lib/pi-suite.mjs";
import { requestToolNames } from "./lib/pi-workbench.mjs";

await offlineCase("ordinary chat sends the native Pi tools and no workflow state", async c => {
	c.reply = () => "native answer";
	const wire = await c.start();
	assert.equal(await wire.turn("hello"), "native answer");
	assert.deepEqual(requestToolNames(c.requests[0]).sort(), ["bash", "edit", "read", "write"]);
	assert(!("plan" in wire.state));
	wire.send({ type: "get_commands" });
	const commands = await wire.wait(() => wire.events.find(e => e.type === "slash_commands")?.commands, "command list");
	assert(!commands.some(cmd => ["plan", "plan-review", "tasks", "todo", "subagents"].includes(cmd.name)));
	for (const key of ["agents", "agentEvents", "plan", "tasks", "jobs", "subagents", "pending", "todos", "ask"]) {
		assert(!(key in wire.activity), key);
	}
	assert.doesNotMatch(JSON.stringify(c.requests[0]), /harness:(plan|task|subagent)|submit_plan|todo_write/);
});

await offlineCase("user tools and commands can reuse retired workflow names", async c => {
	const dir = join(c.profile, "extensions");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "user.js"), `export default function(pi) {
		pi.registerCommand("plan", { handler: async (_, ctx) => ctx.ui.notify("user-command-ok") });
		pi.registerTool({ name: "todo", label: "User todo", description: "User fixture",
			parameters: {type: "object", properties: {}}, execute: async () => ({content: [], details: {}}) });
	}`);
	c.reply = () => "ok";
	const wire = await c.start();
	await wire.submit("/plan");
	await wire.wait(() => wire.events.some(e => e.type === "notice" && e.text === "user-command-ok"), "user command");
	await wire.turn("check extension");
	assert(requestToolNames(c.requests[0]).includes("todo"));
});

await offlineCase("old workflow entries stay inert and Pi restores a read-only tool selection", async c => {
	c.reply = () => "ok";
	const first = await c.start({ settings: { defaultTools: ["read"] } });
	await first.turn("before upgrade");
	const file = first.state.sessionFile;
	let original;
	const next = await c.restart(async () => {
		const session = SessionManager.open(file);
		for (const type of ["plan", "todos", "job", "subagent"]) {
			session.appendCustomEntry("harness:" + type, { id: type, status: "running", title: "legacy-only" });
		}
		original = await readFile(file, "utf8");
		const path = join(c.profile, "settings.json");
		const settings = JSON.parse(await readFile(path, "utf8"));
		delete settings.defaultTools;
		await writeFile(path, JSON.stringify(settings));
	});
	assert.equal(next.id, first.id);
	assert.equal(await readFile(file, "utf8"), original);
	assert.equal(c.requests.length, 1);
	assert(!("plan" in next.state));
	await next.turn("after upgrade");
	assert.deepEqual(requestToolNames(c.requests[1]), ["read"]);
	assert(!JSON.stringify(c.requests[1]).includes("legacy-only"));
	assert((await readFile(file, "utf8")).startsWith(original));
});
