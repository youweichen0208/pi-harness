import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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

await offlineCase("updating todos preserves the leading message prefix for prompt caching", async c => {
	c.reply = (_, n) => "reply-" + n;
	const wire = await c.start();
	assert.equal(await wire.turn("First turn."), "reply-1");
	wire.send({ type: "pi_set_todos", conversationId: wire.id, phases });
	await wire.wait(() => wire.activity.todos.length === 2, "initial todos");
	assert.equal(await wire.turn("Second turn."), "reply-2");
	const done = structuredClone(phases);
	done[0].tasks[0].status = "completed";
	wire.send({ type: "pi_set_todos", conversationId: wire.id, phases: done });
	await wire.wait(() => wire.activity.todos[0].status === "completed", "updated todos");
	assert.equal(await wire.turn("Third turn."), "reply-3");
	const req2 = c.requests[1].messages;
	const req3 = c.requests[2].messages;
	assert.deepEqual(req3[0], req2[0], "Task context must not mutate message 0 (breaks prompt prefix cache)");
	assert(JSON.stringify(req3[0]).includes("First turn."), "Message 0 should remain the original first user turn");
	assert(JSON.stringify(req3.at(-1)).includes("Current task list and background jobs"), "Task context should be appended at the tail");
	assert(JSON.stringify(req3.at(-1)).includes("completed"));
	// A subsequent turn with NO external todo/job changes must NOT append a trailing synthetic note
	// (otherwise Anthropic cache_control is stolen by the ephemeral tail message on every turn).
	assert.equal(await wire.turn("Fourth turn."), "reply-4");
	const req4 = c.requests[3].messages;
	assert(!JSON.stringify(req4.at(-1)).includes("Current task list and background jobs"),
		"Unchanged turns must not append ephemeral harness:task-context at the tail");
	assert(JSON.stringify(req4.at(-1)).includes("Fourth turn."));
});

await offlineCase("model todo calls omit redundant task-context tail while async job exit surfaces once", async c => {
	writeFileSync(join(c.cwd, "quick.cjs"), 'process.stdout.write("fast-ok");');
	let step = 0;
	c.reply = () => {
		step++;
		if (step === 1) return call("todo", { phases });
		if (step === 2) return "todo recorded";
		if (step === 3) return call("bash_task", { command: `"${process.execPath}" ./quick.cjs`, label: "quick" });
		if (step === 4) return "started quick";
		return "done-" + step;
	};
	const wire = await c.start();
	// Model calls todo -> follow-up request after tool result must NOT append synthetic task-context.
	assert.equal(await wire.turn("Plan checklist"), "todo recorded");
	assert(!JSON.stringify(c.requests[1].messages.at(-1)).includes("Current task list and background jobs"),
		"Model-initiated todo must not inject ephemeral tail context");
	// Next turn with no manual edit still has no synthetic tail context.
	assert.equal(await wire.turn("Start quick job"), "started quick");
	assert(!JSON.stringify(c.requests[2].messages.at(-1)).includes("Current task list and background jobs"));
	assert(!JSON.stringify(c.requests[3].messages.at(-1)).includes("Current task list and background jobs"));
	// Wait for quick job to complete asynchronously in the background.
	await wire.wait(() => wire.activity.jobs?.[0]?.status === "completed", "quick job completed");
	// Next turn surfaces the unseen async job completion ONCE, then stops injecting on the turn after.
	assert.equal(await wire.turn("Any job finished?"), "done-5");
	assert(JSON.stringify(c.requests[4].messages.at(-1)).includes("Current task list and background jobs"),
		"Unseen async job transition must surface on the next turn");
	assert.equal(await wire.turn("Continue coding"), "done-6");
	assert(!JSON.stringify(c.requests[5].messages.at(-1)).includes("Current task list and background jobs"),
		"After delivery, subsequent turns must not keep injecting ephemeral tail context");
});

await offlineCase("bash_task runs POSIX shell commands via Pi getShellConfig", async c => {
	let step = 0, id;
	c.reply = body => {
		if (step++ === 0) return call("bash_task", { command: 'VAL=hello_shell; printf "%s" "$VAL"', label: "POSIX check" });
		id ??= JSON.parse(body.messages.flatMap(m => m.content).find(block => block.type === "tool_result").content).id;
		if (step === 2) return call("task_wait", { id, timeoutMs: 10000 });
		if (step === 3) return call("task_output", { id });
		assert(JSON.stringify(body.messages).includes("hello_shell"));
		return "verified";
	};
	const wire = await c.start();
	assert.equal(await wire.turn("Run POSIX shell command."), "verified");
	assert.equal(wire.activity.jobs.find(j => j.id === id)?.status, "completed");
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

if (process.platform !== "win32") {
	await offlineCase("graceful SIGTERM cancel lets a child clean up before exit and SIGKILLs stubborn jobs", async c => {
		const flag = join(c.cwd, "ready");
		const cleaned = join(c.cwd, "cleaned");
		writeFileSync(join(c.cwd, "job.cjs"), [
			'const fs=require("node:fs");',
			'process.on("SIGTERM",()=>{ fs.writeFileSync("cleaned","graceful-ok"); process.exit(0); });',
			'fs.writeFileSync("ready", String(process.pid));',
			'setInterval(()=>{}, 60000);',
		].join("\n"));
		let step = 0;
		c.reply = () => step++ === 0 ? call("bash_task", job) : "started";
		const wire = await c.start();
		assert.equal(await wire.turn("Start graceful job."), "started");
		await wire.wait(() => existsSync(flag) && wire.activity.jobs?.[0]?.status === "running", "graceful job ready");
		const id = wire.activity.jobs[0].id;
		wire.send({ type: "job_cancel", conversationId: wire.id, id });
		await wire.wait(() => wire.activity.jobs?.[0]?.status === "cancelled", "graceful job cancelled");
		assert.equal(readFileSync(cleaned, "utf8"), "graceful-ok", "child should run SIGTERM cleanup handler");
	});

	await offlineCase("graceful cancel SIGKILLs a descendant that ignores SIGTERM after the runner has exited", async c => {
		const armed = join(c.cwd, "armed"), flag = join(c.cwd, "owned");
		const stubborn = "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync('armed',String(process.pid));setTimeout(()=>{},30000)";
		writeFileSync(join(c.cwd, "job.cjs"), [
			'const {spawn}=require("node:child_process");',
			'const child=spawn(process.execPath,["-e",' + JSON.stringify(stubborn) + '],{stdio:"ignore"});',
			'require("node:fs").writeFileSync("owned",JSON.stringify([process.pid,child.pid]));',
			'setInterval(()=>{},60000);',
		].join("\n"));
		let step = 0;
		c.reply = () => step++ === 0 ? call("bash_task", job) : "started";
		const wire = await c.start();
		assert.equal(await wire.turn("Start the stubborn tree."), "started");
		// The descendant must have installed its handler, or SIGTERM would simply kill it.
		await wire.wait(() => existsSync(armed) && existsSync(flag) && wire.activity.jobs?.[0]?.status === "running", "stubborn tree armed");
		const id = wire.activity.jobs[0].id, pids = JSON.parse(readFileSync(flag, "utf8"));
		assert(pids.every(alive));
		wire.send({ type: "job_cancel", conversationId: wire.id, id });
		await wire.wait(() => wire.activity.jobs?.[0]?.status === "cancelled" && !pids.some(alive), "descendant swept after cancel", 12000);
		assert.equal(record(c, id).status, "cancelled");
	});
}

await offlineCase("job_cancel succeeds during external conflict, timeoutMs stops long jobs, and Web shutdown records final job state", async c => {
	const flag = join(c.cwd, "conflict-ready");
	writeFileSync(join(c.cwd, "job.cjs"), [
		'require("node:fs").writeFileSync("conflict-ready", String(process.pid));',
		'setInterval(()=>{}, 60000);',
	].join("\n"));
	let step = 0, timedOutId;
	c.reply = () => {
		if (step === 0) { step++; return call("bash_task", job); }
		if (step === 1) { step++; return "job1 running"; }
		if (step === 2) { step++; return call("bash_task", { ...job, label: "Short timeout", timeoutMs: 1200 }); }
		if (step === 3) { step++; return "timeout job started"; }
		if (step === 4) { step++; return call("bash_task", { ...job, label: "Graceful shutdown" }); }
		if (step === 6) { step++; return call("task_status", { id: timedOutId }); }
		if (step === 7) { step++; return call("task_output", { id: timedOutId }); }
		if (step === 8) { step++; return "timeout inspected"; }
		return "shutdown job started";
	};
	let wire = await c.start();
	// 1) Short timeoutMs terminates a sleeping job automatically.
	step = 2;
	assert.equal(await wire.turn("Start short timeout job."), "timeout job started");
	await wire.wait(() => wire.activity.jobs?.some(j => j.label === "Short timeout" && j.status === "interrupted"),
		"timed-out job marked interrupted", 12000);
	// The status alone matches a crash; what the model reads must say it was the time limit.
	timedOutId = wire.activity.jobs.find(j => j.label === "Short timeout").id;
	step = 6;
	assert.equal(await wire.turn("Inspect the timed-out job."), "timeout inspected");
	const [status, output] = wire.messages.filter(m => m.role === "toolResult").slice(-2).map(m => JSON.parse(textOf(m)));
	assert.equal(status.status, "interrupted");
	assert.match(status.note, /1200 ms time limit/);
	assert.match(output.output, /\[Stopped: reached the 1200 ms time limit\]\s*$/);

	// 2) Web graceful shutdown persists final interrupted harness:job entry to JSONL.
	step = 4;
	assert.equal(await wire.turn("Start shutdown job."), "shutdown job started");
	await wire.wait(() => wire.activity.jobs?.some(j => j.label === "Graceful shutdown" && j.status === "running"),
		"shutdown job running");
	const sessionFile = wire.state.sessionFile;
	wire = await c.restart();
	const persistedLines = readFileSync(sessionFile, "utf8").trim().split("\n").map(l => JSON.parse(l));
	assert(persistedLines.some(e => e.type === "custom" && e.customType === "harness:job" && e.data?.label === "Graceful shutdown" && e.data?.status === "interrupted"),
		"Expected Web session_shutdown to persist final interrupted harness:job entry");

	// 3) External file conflict still allows job_cancel without mutating the external file.
	step = 0;
	assert.equal(await wire.turn("Start conflict job."), "job1 running");
	await wire.wait(() => existsSync(flag) && wire.activity.jobs?.some(j => j.status === "running"), "conflict job running");
	const runningJob = wire.activity.jobs.find(j => j.status === "running");
	const pid = Number(readFileSync(flag, "utf8"));
	const externalMarker = JSON.stringify({ type: "custom", id: "ext-1", parentId: null, timestamp: new Date().toISOString(), customType: "external:note", data: { ok: true } }) + "\n";
	appendFileSync(wire.state.sessionFile, externalMarker);
	wire.send({ type: "pi_recheck" });
	await wire.wait(() => wire.state.runtime?.conflict === true, "external conflict detected");
	const beforeCancel = readFileSync(wire.state.sessionFile, "utf8");
	wire.send({ type: "job_cancel", conversationId: wire.id, id: runningJob.id });
	await wire.wait(() => wire.activity.jobs?.find(j => j.id === runningJob.id)?.status === "cancelled" && !alive(pid),
		"job cancelled despite external conflict");
	assert.equal(readFileSync(wire.state.sessionFile, "utf8"), beforeCancel, "conflict-mode cancel must not overwrite external session file");
});

await offlineCase("ask card can still be answered while a background command is running", async c => {
	const flag = join(c.cwd, "ask-bg-ready");
	writeFileSync(join(c.cwd, "job.cjs"), [
		'require("node:fs").writeFileSync("ask-bg-ready", String(process.pid));',
		'setInterval(()=>{}, 60000);',
	].join("\n"));
	let step = 0;
	c.reply = () => {
		if (step === 0) { step++; return call("bash_task", job); }
		if (step === 1) { step++; return "bg started"; }
		if (step === 2) { step++; return call("ask", { questions: [{ question: "Continue?", options: ["Yes", "No"] }] }); }
		return "answered while running";
	};
	const wire = await c.start();
	assert.equal(await wire.turn("Start background job."), "bg started");
	await wire.wait(() => existsSync(flag) && wire.activity.jobs?.some(j => j.status === "running"), "bg running");
	const runningJob = wire.activity.jobs.find(j => j.status === "running");
	try {
		const turn = wire.turn("Ask me something.");
		await wire.wait(() => wire.state.plan?.panel?.form?.questions?.[0]?.title === "Continue?", "ask panel open");
		const { generation, panel } = wire.state.plan;
		const req1 = randomUUID(), req2 = randomUUID();
		const r1 = await wire.request({ type: "pi_interaction", requestId: req1, conversationId: wire.id, generation,
			action: { kind: "control", revision: panel.revision, id: panel.form.id + "/option:0" } },
			m => m.type === "pi_interaction_result" && m.requestId === req1);
		assert.equal(r1.ok, true, "selecting ask option must succeed while background job runs: " + r1.error);
		await wire.wait(() => wire.state.plan?.panel?.revision > panel.revision, "revision advanced");
		const rev2 = wire.state.plan.panel.revision;
		const r2 = await wire.request({ type: "pi_interaction", requestId: req2, conversationId: wire.id, generation,
			action: { kind: "control", revision: rev2, id: panel.form.id + "/submit" } },
			m => m.type === "pi_interaction_result" && m.requestId === req2);
		assert.equal(r2.ok, true, "submitting ask card must succeed while background job runs: " + r2.error);
		assert.equal(await turn, "answered while running");
	} finally {
		wire.send({ type: "job_cancel", conversationId: wire.id, id: runningJob.id });
		await wire.wait(() => wire.activity.jobs?.find(j => j.id === runningJob.id)?.status !== "running", "bg cleaned up");
	}
});
