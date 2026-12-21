import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { terminal } from "./lib/pi-terminal.mjs";
import { call } from "./lib/pi-case-utils.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";
import { requestToolNames, textOf } from "./lib/pi-workbench.mjs";

const setup = { settings: { lastChangelogVersion: "1.10.0", quietStartup: true, defaultThinkingLevel: "off" } };

await offlineCase("Web and official terminal share one locked session using native Pi tools", async c => {
	const wire = await c.start(setup);
	c.reply = () => "initial answer";
	assert.equal(await wire.turn("start in Web"), "initial answer");
	const id = wire.id, file = wire.state.sessionFile, runtime = wire.state.runtime;
	const key = createHash("sha256").update(id).digest("hex");
	const lock = new DatabaseSync(join(c.data, "pi", "ownership", key + ".sqlite"), { timeout: 0 });
	let checks = 0, gaps = 0;
	const probe = () => {
		try { lock.exec("BEGIN EXCLUSIVE"); gaps++; lock.exec("ROLLBACK"); }
		catch (error) { assert.match(error.message, /locked/); checks++; }
	};
	const timer = setInterval(probe, 8);
	try {
		const term = terminal(wire);
		await term.open();
		assert(!wire.state.runtime.hostId);
		const requestId = randomUUID();
		const refused = await wire.request({ type: "prompt", requestId, text: "reject concurrent Web input",
			target: { cwd: wire.state.cwd, conversationId: id, sessionId: id } },
			m => m.type === "prompt_result" && m.requestId === requestId && m.receipt !== "processing");
		assert.equal(refused.receipt, "rejected");
		assert.equal(c.requests.length, 1);
		c.reply = (body, i) => {
			const tools = requestToolNames(body);
			assert(!tools.includes("embedded_browser") && !tools.includes("remote_exec"));
			assert.deepEqual(tools, requestToolNames(c.requests[0]));
			return i === 2 ? call("bash", { command: "echo native-pi" }) : "terminal complete";
		};
		await term.submit("check terminal tools");
		await term.wait(() => term.output().includes("terminal complete"), "terminal completed");
		await term.back();
		assert.equal(wire.id, id);
		assert.equal(wire.state.sessionFile, file);
		assert.notEqual(wire.state.runtime.runtimeId, runtime.runtimeId);
		assert.notEqual(wire.state.runtime.hostId, runtime.hostId);
		assert(wire.messages.some(m => textOf(m) === "terminal complete"));
		assert(wire.messages.some(m => m.toolName === "bash" && textOf(m).includes("native-pi")));
		assert.equal(gaps, 0);
		assert(checks > 50);
	} finally { clearInterval(timer); lock.close(); }
});

await offlineCase("empty session handoff persists the ID and restores the web writer", async c => {
	const wire = await c.start(setup);
	const term = terminal(wire), id = wire.id;
	await term.open();
	await term.submit("/quit");
	await term.wait(() => !wire.state.runtime.tui && wire.state.runtime.runtimeId, "official quit");
	assert.equal(wire.id, id);
	assert(existsSync(wire.state.sessionFile));
	assert.equal(wire.messages.length, 0);
	c.reply = () => "web again";
	assert.equal(await wire.turn("reconnected"), "web again");
	assert.equal(c.requests.length, 1);
});

await offlineCase("stale terminal input and CLI interruption cannot repeat a request", async c => {
	const wire = await c.start(setup), term = terminal(wire);
	c.reply = () => "saved once";
	await term.open();
	const generation = wire.state.runtime.runtimeId;
	await term.back();
	await term.open();
	assert.notEqual(wire.state.runtime.runtimeId, generation);
	const count = wire.events.length;
	term.command("input", { generation, data: "must be ignored\r" });
	await term.wait(() => wire.events.slice(count).some(m => m.type === "notice" && /expired/.test(m.text)), "stale input");
	assert.equal(c.requests.length, 0);
	await term.submit("one request");
	await term.wait(() => term.output().includes("saved once"), "model response");
	const key = createHash("sha256").update(wire.id).digest("hex");
	const record = join(c.data, "pi", "ownership", key + ".owner");
	const { pid } = JSON.parse(readFileSync(record, "utf8"));
	assert(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
	process.kill(pid, "SIGKILL");
	await term.wait(() => !wire.state.runtime.tui && wire.state.runtime.interrupted && wire.state.runtime.ready, "interruption reported");
	assert.notEqual(JSON.parse(readFileSync(record, "utf8")).pid, pid);
	assert(wire.messages.some(m => textOf(m) === "saved once"));
	c.reply = () => "continued manually";
	assert.equal(await wire.turn("user resumes"), "continued manually");
	assert.equal(c.requests.length, 2);
	assert(!JSON.stringify(c.requests).includes("must be ignored"));
});

await offlineCase("Pi TUI protects session ownership", async c => {
	const wire = await c.start(setup), term = terminal(wire);
	const id = wire.id;
	await term.open();
	await term.submit("/new");
	await term.wait(() => term.output().includes("Return to the workbench"), "blocked conversation change");
	await term.back();
	assert.equal(wire.id, id);
}, { noRequests: true });

await offlineCase("CLI handoff waits for extension dialogs", async c => {
	const dir = join(c.profile, "extensions");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "confirm.ts"), 'export default pi => pi.registerCommand("request-confirmation", {handler: async (_, ctx) => {void ctx.ui.confirm("Allow?", "A test.");}})');
	const wire = await c.start(setup);
	const blocked = async () => {
		const { hostId, runtimeId } = wire.state.runtime;
		const result = await wire.request({ type: "pi_tui", action: "open", conversationId: wire.id }, m => m.type === "notice" && m.level === "error");
		assert.match(result.text, /Finish the current turn/);
		assert(!wire.state.runtime.tui);
		assert.equal(wire.state.runtime.hostId, hostId);
		assert.equal(wire.state.runtime.runtimeId, runtimeId);
	};
	await wire.submit("/request-confirmation");
	const dialog = await wire.wait(() => wire.events.find(m => m.type === "dialog" && m.title === "Allow?"), "pending confirmation");
	await blocked();
	wire.send({ type: "dialog_response", id: dialog.id, conversationId: wire.id, value: false });
	await wire.wait(() => wire.events.some(m => m.type === "dialog_closed" && m.id === dialog.id), "confirmation resolved");
	const term = terminal(wire);
	await term.open();
	await term.back();
}, { noRequests: true });
