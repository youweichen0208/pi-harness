import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call, nonce, read } from "./lib/pi-case-utils.mjs";
import { requestToolNames, textOf, toolCalls } from "./lib/pi-workbench.mjs";
const childDir = (c, parent) => join(c.data, "pi", "subagents", parent);
const records = file => readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
const transcript = (wire, id, before) => {
	const requestId = randomUUID();
	return wire.request({ type: "omp_activity", action: "transcript", id, conversationId: wire.id, before, requestId },
		m => m.type === "omp_subagent_transcript" && m.requestId === requestId);
};

await offlineCase("four simultaneous children, isolated histories, exact tools and bounded summaries", async c => {
	const root = nonce();
	const tasks = Array.from({ length: 4 }, (_, i) => ({ name: "Agent " + i, task: "inspect " + nonce(), tools: ["read"] }));
	const keys = tasks.map(nonce);
	const started = new Set(), release = Promise.withResolvers();
	await Promise.all(keys.map((value, i) => writeFile(join(c.cwd, "proof-" + i), value)));
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(root)) {
			if (body.messages.length === 1) return call("task", { tasks });
			for (const key of keys) assert(!input.includes(key), "child tool output leaked to parent");
			for (const task of tasks) assert(input.includes("Summary " + task.name));
			return "batch complete";
		}
		assert.equal(body.model, c.model);
		assert.deepEqual(requestToolNames(body), ["read"]);
		assert.equal(tasks.filter(t => input.includes(t.task)).length, 1);
		const index = tasks.findIndex(t => input.includes(t.task));
		assert(index >= 0);
		if (input.includes(keys[index])) {
			assert.equal(keys.filter(k => input.includes(k)).length, 1);
			return "Summary " + tasks[index].name + " " + "x".repeat(10000);
		}
		assert(!started.has(index));
		started.add(index);
		await release.promise;
		return read("proof-" + index);
	};
	let wire = await c.start();
	const parent = wire.id;
	const turn = wire.turn(root);
	turn.catch(() => {});
	try {
		await wire.wait(() => started.size === 4 && wire.activity.agents.filter(a => a.status === "running").length === 4, "four in flight");
		const other = await c.connect({ clientId: randomUUID() });
		await other.ready();
		const denied = await transcript(other, wire.activity.agents[0].id);
		assert(denied.unavailable && !denied.messages.length);
		assert((await transcript(wire, "../escape")).unavailable);
		assert.equal(readdirSync(childDir(c, parent)).length, 4);
	} finally { release.resolve(); }
	assert.equal(await turn, "batch complete");
	assert.equal(wire.activity.agents.length, 4);
	const taskCalls = toolCalls(wire.messages);
	assert.deepEqual(taskCalls.map(call => call.name), ["task"]);
	const result = wire.messages.find(m => m.role === "toolResult" && m.toolName === "task");
	assert.equal(result.agents.length, 4);
	assert(textOf(result).length < 10000);
	const original = wire.state.sessionFile;
	assert.equal(readdirSync(dirname(original)).filter(f => f.endsWith(".jsonl")).length, 1);
	const file = readFileSync(original, "utf8");
	for (const key of keys) assert(!file.includes(key));
	for (const entry of records(original).filter(e => e.customType === "harness:subagent")) {
		assert(!entry.data.messages && !entry.data.content);
		assert(JSON.stringify(entry.data).length < 1000);
	}
	for (const agent of wire.activity.agents) {
		assert.equal(agent.status, "completed");
		assert.equal(agent.parentToolCallId, taskCalls[0].id);
		const path = join(childDir(c, parent), agent.id + ".jsonl");
		const log = records(path);
		assert.equal(log[0].id, agent.id);
		const i = tasks.findIndex(task => agent.title === task.name);
		assert(log.some(e => e.type === "message" && JSON.stringify(e.message).includes(keys[i])));
		const page = await transcript(wire, agent.id);
		assert(page.messages.some(m => textOf(m).includes(keys[i])));
	}
	wire = await c.restart();
	assert(wire.state.runtime.readOnly);
	assert.equal(wire.activity.agents.filter(a => a.status === "completed").length, 4);
	assert((await transcript(wire, wire.activity.agents[0].id)).messages.length >= 4);
	assert(wire.state.runtime.readOnly);
	assert.equal(c.requests.length, 10);
});

for (const stop of ["cancel-all", "crash"]) {
	await offlineCase("subagents " + stop + " and restart without replay", async c => {
		const release = Promise.withResolvers();
		const root = nonce();
		c.reply = async body => {
			if (JSON.stringify(body.messages).includes(root)) return body.messages.length > 1 ? "cancelled" :
				call("task", { tasks: ["East", "West"].map(name => ({ name, task: name })) });
			await release.promise;
			return "too late";
		};
		let wire = await c.start();
		try {
			await wire.submit(root);
			await wire.wait(() => c.requests.length === 3 && wire.activity.agents.length === 2, "active children");
			if (stop === "cancel-all") wire.action("cancel");
			else {
				const dir = join(c.data, "pi", "ownership");
				const key = createHash("sha256").update(wire.id).digest("hex");
				const pid = JSON.parse(readFileSync(join(dir, key + ".owner"), "utf8")).pid;
				assert(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
				process.kill(pid, "SIGKILL");
			}
			const outcome = stop === "cancel-all" ? "aborted" : "interrupted";
			await wire.wait(() => !wire.state.isStreaming && wire.activity.agents.filter(a => a.status === outcome).length === 2, outcome);
			assert(!wire.messages.some(m => textOf(m).includes("too late")));
			const count = c.requests.length;
			release.resolve();
			wire = await c.restart();
			assert.equal(wire.activity.agents.filter(a => a.status === outcome).length, 2);
			assert.equal(c.requests.length, count);
			assert(existsSync(childDir(c, wire.id)));
		} finally { release.resolve(); }
	});
}

await offlineCase("subagent transcript paging has no gaps, no duplicate rows and no extra model calls", async c => {
	const parent = nonce(), instruction = "Read one line at a time";
	const proof = nonce();
	await writeFile(join(c.cwd, "proof"), proof);
	let reads = 0;
	c.reply = body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(parent)) return body.messages.length > 1 ? "done" :
			call("task", { tasks: [{ name: "Reader", task: instruction, tools: ["read"] }] });
		assert(input.includes(instruction));
		return reads++ < 21 ? read("proof") : "end of child";
	};
	const wire = await c.start();
	assert.equal(await wire.turn(parent), "done");
	const agent = wire.activity.agents[0];
	const last = await transcript(wire, agent.id);
	assert.equal(last.messages.length, 40);
	assert(last.before > 0);
	const first = await transcript(wire, agent.id, last.before);
	assert.equal(first.before, undefined);
	const all = [...first.messages, ...last.messages];
	assert.equal(new Set(all.map(m => m.id)).size, all.length);
	assert.equal(all.filter(m => m.role === "toolResult" && textOf(m).includes(proof)).length, 21);
	assert.equal(textOf(all[0]), instruction);
	assert.equal(textOf(all.at(-1)), "end of child");
	assert((await transcript(wire, agent.id, -4)).unavailable);
	assert((await transcript(wire, agent.id, 99999)).unavailable);
	assert.equal(c.requests.length, 24);
}, { maxRequests: 24 });

await offlineCase("subagent batch limits and capability requests fail before launching a child", async c => {
	c.reply = (_, n) => {
		if (n === 1) return call("task", { tasks: Array.from({ length: 5 }, (_, i) => ({ name: "child-" + i, task: "read" })) });
		if (n === 2) return call("task", { tasks: [{ name: "unauthorized", task: "probe", tools: ["ask", "task", "remote_exec", "embedded_browser", "desktop_click"] }] });
		assert.equal(n, 3);
		return "rejected";
	};
	const wire = await c.start();
	await wire.turn("Verify denied tasks");
	assert.equal(wire.messages.filter(m => m.role === "toolResult" && m.isError).length, 2);
	assert(!wire.activity.agents.length);
	assert(!existsSync(childDir(c, wire.id)));
}, { maxRequests: 3 });
