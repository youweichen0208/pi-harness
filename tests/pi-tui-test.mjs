import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters as clean } from "node:util";
import { call } from "./lib/pi-case-utils.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";
import { requestToolNames, textOf } from "./lib/pi-workbench.mjs";

const setup = { settings: { lastChangelogVersion: "1.10.0", quietStartup: true, defaultThinkingLevel: "off" } };
function terminal(wire) {
	let start = wire.events.length;
	const output = () => clean(wire.events.slice(start).filter(m => m.type === "omp_tui_output").map(m => m.data).join(""));
	const command = (action, extra = {}) => wire.send({ type: "omp_tui", conversationId: wire.id, generation: wire.state.runtime.runtimeId, action, ...extra });
	const write = data => command("input", { data });
	const submit = async data => { write(data); await delay(150); write("\r"); };
	const wait = async (predicate, label) => {
		try { await wire.wait(predicate, label, 14500); }
		catch (e) {
			console.error("PTY", output().slice(-1500), wire.events.filter(m => m.type === "notice").slice(-4));
			throw e;
		}
	};
	const open = async () => {
		start = wire.events.length;
		command("open", { cols: 115, rows: 32 });
		await wait(() => wire.state.runtime.tui === "active" && /fixture/i.test(output()), "official Pi terminal");
		command("resize", { cols: 108, rows: 30 });
		command("replay");
		await wait(() => wire.events.slice(start).some(e => e.type === "omp_tui_output" && e.reset && e.data), "PTY replay");
		await delay(200);
	};
	const back = async () => {
		command("close");
		await wait(() => !wire.state.runtime.tui && wire.state.runtime.runtimeId && wire.state.runtime.ready, "return to Web");
	};
	return { command, open, back, wait, write, submit, output };
}

await offlineCase("Web and official terminal share one locked session across all three extensions", async c => {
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
			if (i === 2) {
				for (const tool of ["ask", "task", "todo", "bash_task", "task_wait"]) assert(tools.includes(tool), tool);
				return call("todo", { phases: [{ name: "Terminal", tasks: [{ content: "Check output", status: "completed" }] }] });
			}
			if (i === 3) return call("task", { tasks: [{ name: "Report", task: "Read with no tools.", tools: ["read"] }] });
			if (i === 4) { assert.deepEqual(tools, ["read"]); return "separate child evidence"; }
			if (i === 5) return call("bash_task", { command: "echo terminal-job", label: "Terminal job" });
			if (i === 6) return "terminal complete";
			if (i === 7) {
				assert.deepEqual(tools.sort(), ["ask", "find", "grep", "ls", "read", "submit_plan"]);
				return call("submit_plan", { text: "# Returned plan\n\nInspect the task." });
			}
			return "review in Web";
		};
		await term.submit("check terminal tools");
		await term.wait(() => term.output().includes("terminal complete") && readFileSync(file, "utf8").includes('"status":"completed"'), "TUI tools");
		await term.wait(() => readFileSync(file, "utf8").split("\n").some(line => line.includes("harness:job") && line.includes('"status":"completed"')), "terminal job");
		await term.submit("/plan");
		await term.wait(() => readFileSync(file, "utf8").includes("harness:plan"), "TUI plan");
		await term.submit("propose a plan");
		await term.wait(() => term.output().includes("review in Web"), "plan submitted");
		await term.back();
		assert.equal(wire.id, id);
		assert.equal(wire.state.sessionFile, file);
		assert.notEqual(wire.state.runtime.runtimeId, runtime.runtimeId);
		assert.notEqual(wire.state.runtime.hostId, runtime.hostId);
		assert.equal(wire.state.plan.review.title, "Returned plan");
		assert.equal(wire.activity.todos[0].phase, "Terminal");
		assert.equal(wire.activity.jobs[0].status, "completed");
		assert.equal(wire.activity.agents[0].status, "completed");
		assert(wire.messages.some(m => textOf(m) === "review in Web"));
		assert.equal(c.requests.length, 8);
		const count = wire.events.length;
		term.command("open");
		await wire.wait(() => wire.events.slice(count).some(m => m.type === "notice" && m.level === "error"), "unresolved review blocks handoff");
		assert(!wire.state.runtime.tui);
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

await offlineCase("Pi TUI protects ownership, questions and read-only shell access", async c => {
	const wire = await c.start(setup), term = terminal(wire);
	const id = wire.id;
	c.reply = (body, n) => {
		if (n === 1) return call("ask", { questions: [{ question: "Choose target", options: ["Local", "Both"] }] });
		assert(JSON.stringify(body.messages.at(-1)).includes("Local"));
		return "Answer received";
	};
	await term.open();
	await term.submit("/new");
	await term.wait(() => term.output().includes("Return to the workbench"), "blocked conversation change");
	await term.submit("/plan");
	await term.wait(() => term.output().includes("read only"), "planning mode");
	await term.submit("!echo forbidden > blocked.txt");
	await term.wait(() => term.output().includes("Commands are disabled"), "shell guard");
	assert(!existsSync(join(c.cwd, "blocked.txt")));
	await term.submit("ask me before going further");
	await term.wait(() => term.output().includes("Write an answer"), "terminal question");
	term.write("\r");
	await term.wait(() => term.output().includes("Answer received"), "answered in terminal");
	await term.back();
	assert.equal(wire.id, id);
	assert(wire.state.plan);
	assert.equal(c.requests.length, 2);
});

await offlineCase("CLI handoff waits for dialogs and running jobs", async c => {
	const dir = join(c.profile, "extensions");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "confirm.ts"), 'export default pi => pi.registerCommand("request-confirmation", {handler: async (_, ctx) => {void ctx.ui.confirm("Allow?", "A test.");}})');
	writeFileSync(join(c.cwd, "wait.cjs"), 'setTimeout(()=>{},60000);');
	const wire = await c.start(setup);
	const blocked = async () => {
		const { hostId, runtimeId } = wire.state.runtime;
		const result = await wire.request({ type: "omp_tui", action: "open", conversationId: wire.id }, m => m.type === "notice" && m.level === "error");
		assert.match(result.text, /Finish running tasks/);
		assert(!wire.state.runtime.tui);
		assert.equal(wire.state.runtime.hostId, hostId);
		assert.equal(wire.state.runtime.runtimeId, runtimeId);
	};
	await wire.submit("/request-confirmation");
	const dialog = await wire.wait(() => wire.events.find(m => m.type === "dialog" && m.title === "Allow?"), "pending confirmation");
	await blocked();
	wire.send({ type: "dialog_response", id: dialog.id, conversationId: wire.id, value: false });
	await wire.wait(() => wire.events.some(m => m.type === "dialog_closed" && m.id === dialog.id), "confirmation resolved");
	c.reply = (_, n) => n === 1 ? call("bash_task", { command: '"' + process.execPath + '" wait.cjs', label: "Waiting" }) : "job started";
	assert.equal(await wire.turn("start a job"), "job started");
	assert.equal(wire.activity.jobs[0].status, "running");
	await blocked();
	wire.send({ type: "job_cancel", id: wire.activity.jobs[0].id, conversationId: wire.id });
	await wire.wait(() => wire.activity.jobs[0].status === "cancelled", "job cancelled");
	const term = terminal(wire);
	await term.open();
	await term.back();
	assert.equal(c.requests.length, 2);
});
