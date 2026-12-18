import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { processIsAlive } from "../dist/server/process-alive.js";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call } from "./lib/pi-case-utils.mjs";
import { requestToolNames, textOf } from "./lib/pi-workbench.mjs";

const names = ["todo", "bash_task", "task_status", "task_output", "task_wait", "task_cancel"];
const phases = [{ name: "Build", tasks: [{ content: "Run tests", status: "in_progress" }] },
	{ name: "Verify", tasks: [{ content: "Read report", status: "pending" }] }];
const lastResult = w => w.messages.findLast(m => m.role === "toolResult");
await offlineCase("phased todo, manual edits, restart and clear", async c => {
	c.reply = body => {
		for (const name of names) assert(requestToolNames(body).includes(name), name);
		return body.messages.length === 1 ? call("todo", { phases }) : "updated";
	};
	let wire = await c.start();
	assert.equal(await wire.turn("Prepare a checklist."), "updated");
	assert.deepEqual(wire.activity.todos.map(t => t.phase), ["Build", "Verify"]);
	assert.deepEqual(lastResult(wire).todos, wire.activity.todos);
	const edit = phases => wire.send({ type: "pi_set_todos", conversationId: wire.id, phases });
	const copy = structuredClone(phases);
	copy[0].tasks[0].status = "completed";
	edit(copy);
	await wire.wait(() => wire.activity.todos[0].status === "completed", "manual update");
	edit([{ name: "", tasks: [{ content: "fail", status: "bogus" }] }]);
	await wire.wait(() => wire.events.some(e => e.type === "notice" && /invalid todo/i.test(e.text)), "invalid phase rejected");
	const id = wire.id;
	wire = await c.restart();
	assert.equal(wire.id, id);
	assert.deepEqual(wire.activity.todos.map(t => t.status), ["completed", "pending"]);
	assert.equal(wire.state.runtime.readOnly, true);
	edit([]);
	await wire.wait(() => !wire.activity.todos.length, "clear");
	wire = await c.restart();
	assert.equal(wire.activity.todos.length, 0);
	wire.send({ type: "new_chat" });
	await wire.wait(() => wire.id !== id && wire.state.runtime.ready, "empty session");
	wire.send({ type: "pi_set_todos", conversationId: id, phases });
	await wire.wait(() => wire.events.some(e => e.type === "notice" && e.level === "error"), "scope rejection");
	assert.equal(wire.activity.todos.length, 0);
	edit(phases);
	await wire.wait(() => wire.activity.todos.length === 2, "initial edits without messages");
	const fresh = wire.id;
	wire = await c.restart();
	assert.equal(wire.id, fresh);
	assert.equal(wire.activity.todos.length, 2);
	wire.send({ type: "switch_conversation", id });
	await wire.wait(() => wire.id === id && !wire.activity.todos.length, "isolated branches");
	assert.equal(c.requests.length, 2);
});

await offlineCase("manual checklist visible to the next turn, no synthetic messages on disk", async c => {
	const wire = await c.start();
	wire.send({ type: "pi_set_todos", conversationId: wire.id, phases });
	await wire.wait(() => wire.activity.todos.length === 2, "manual list");
	c.reply = body => {
		const prompt = JSON.stringify(body.messages);
		assert(prompt.includes("Run tests") && prompt.includes("Read report"));
		return "confirmed";
	};
	assert.equal(await wire.turn("Check my task list."), "confirmed");
	assert(!readFileSync(wire.state.sessionFile, "utf8").includes("harness:task-context"));
});

function record(c, id) {
	const db = new DatabaseSync(join(c.data, "pi", "workbench.sqlite"), { readOnly: true, timeout: 2000 });
	try { return db.prepare("SELECT * FROM jobs WHERE jobId=?").get(id); }
	finally { db.close(); }
}
const alive = processIsAlive;
const runScript = '"' + process.execPath + '" ./job.cjs';
const job = { command: runScript, label: "Test command" };
function download(c, j, params = {}) {
	const url = new URL(j.outputUrl, c.url);
	for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
	return fetch(url);
}

await offlineCase("background result, bounded tail and scoped file", async c => {
	writeFileSync(join(c.cwd, "job.cjs"), 'process.stdout.write("head" + "x".repeat(300000) + "tail"); process.exitCode = 3;');
	let step = 0, id;
	c.reply = body => {
		if (step++ === 0) return call("bash_task", job);
		const input = JSON.stringify(body.messages);
		id ??= JSON.parse(body.messages.flatMap(m => m.content).find(block => block.type === "tool_result").content).id;
		assert(id);
		if (step === 2) return call("task_wait", { id, timeoutMs: 12000 });
		if (step === 3) return call("task_status", { id });
		if (step === 4) return call("task_output", { id });
		assert(input.includes("tail") && input.includes("truncated"));
		assert(input.length < 60000);
		return "done";
	};
	let wire = await c.start();
	assert.equal(await wire.turn("Run and inspect."), "done");
	const current = () => wire.activity.jobs.find(j => j.id === id);
	assert.equal(current().status, "failed");
	assert.equal(current().exitCode, 3);
	assert(current().truncated);
	assert(lastResult(wire).jobs[0].id === id);
	assert(textOf(lastResult(wire)).length < 18000);
	const output = await download(c, current());
	assert.equal(output.status, 200);
	assert.match(output.headers.get("content-disposition"), /attachment/);
	assert.equal(await output.text(), "head" + "x".repeat(300000) + "tail");
	for (const key of ["clientId", "conversationId", "jobId"]) {
		assert([403, 404].includes((await download(c, current(), { [key]: randomUUID() })).status));
	}
	assert.equal(record(c, id).status, "failed");
	wire = await c.restart();
	assert.equal(current().status, "failed");
	assert.equal((await download(c, current())).status, 200);
	assert.equal(c.requests.length, 5);
	const session = wire.id, file = wire.state.sessionFile;
	wire.send({ type: "delete_session", path: session });
	await wire.wait(() => wire.id !== session && !existsSync(file) &&
		!wire.events.filter(event => event.type === "sessions").at(-1)?.sessions.some(s => s.path === file), "deleted session");
	assert.equal(record(c, id), undefined);
	assert(!existsSync(join(c.data, "pi", "jobs", id + ".log")));
});

for (const stop of ["cancel", "crash", "host-crash"]) {
	await offlineCase("background process tree " + stop + " with no replay", async c => {
		const flag = join(c.cwd, "owned");
		writeFileSync(join(c.cwd, "job.cjs"), [
			'const {spawn}=require("node:child_process");',
			'const child=spawn(process.execPath,["-e","setTimeout(()=>{},60000)"]);',
			'require("node:fs").writeFileSync("owned",JSON.stringify([process.pid,child.pid]));',
		].join("\n"));
		let id, step = 0;
		c.reply = () => step++ === 0 ? call("bash_task", job) : step === 3 ? call("task_cancel", { id }) : "ok";
		let wire = await c.start();
		assert.equal(await wire.turn("Start the tree."), "ok");
		await wire.wait(() => existsSync(flag) && wire.activity.jobs?.[0]?.status === "running", "tree started");
		id = wire.activity.jobs[0].id;
		const pids = JSON.parse(readFileSync(flag, "utf8"));
		const row = record(c, id);
		assert(row.pid > 1 && row.pgid === row.pid && row.startTime && row.bootId);
		assert.equal(row.workerRuntimeId, wire.state.runtime.runtimeId);
		assert.equal(row.status, "running");
		assert(pids.every(alive));
		if (stop === "cancel") assert.equal(await wire.turn("Cancel the tree."), "ok");
		else if (stop === "host-crash") {
			c.crashHost();
			wire = await c.restart(() => {
				assert.equal(record(c, id).status, "running");
				assert(alive(row.pid));
			});
		}
		else {
			const key = createHash("sha256").update(wire.id).digest("hex");
			const pid = JSON.parse(readFileSync(join(c.data, "pi", "ownership", key + ".owner"), "utf8")).pid;
			assert(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
			process.kill(pid, "SIGKILL");
		}
		const expected = stop === "cancel" ? "cancelled" : "interrupted";
		await wire.wait(() => wire.activity.jobs?.[0]?.status === expected && !pids.some(alive) && !alive(row.pid), "tree reaped");
		assert.equal(record(c, id).status, expected);
		const count = c.requests.length;
		wire = await c.restart();
		assert.equal(wire.activity.jobs[0].status, expected);
		assert.equal(c.requests.length, count);
		assert(!pids.some(alive));
	});
}
