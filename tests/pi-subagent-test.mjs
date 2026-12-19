import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call, nonce, read } from "./lib/pi-case-utils.mjs";
import { requestToolNames, textOf, toolCalls } from "./lib/pi-workbench.mjs";
const childDir = (c, parent) => join(c.data, "pi", "subagents", parent);
const records = file => readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
/** A one-commit git repository in the case's working directory; returns a git runner bound to it. */
const repository = async c => {
	const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: c.cwd, encoding: "utf8" }).trim();
	await writeFile(join(c.cwd, "README.md"), "hello\n");
	git("init", "-q");
	git("add", "-A");
	git("commit", "-q", "-m", "init");
	return git;
};
const transcript = (wire, id, before) => {
	const requestId = randomUUID();
	return wire.request({ type: "pi_activity", action: "transcript", id, conversationId: wire.id, before, requestId },
		m => m.type === "pi_subagent_transcript" && m.requestId === requestId);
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
	assert(textOf(result).includes("[truncated; inspect subagent transcript]"));
	const original = wire.state.sessionFile;
	assert.equal(readdirSync(dirname(original)).filter(f => f.endsWith(".jsonl")).length, 1);
	const file = readFileSync(original, "utf8");
	for (const key of keys) assert(!file.includes(key));
	for (const entry of records(original).filter(e => e.customType === "harness:subagent")) {
		assert(!entry.data.messages && !entry.data.content);
		assert(JSON.stringify(entry.data).length < 1000);
	}
	const childUsage = records(original).filter(e => e.type === "usage" && e.kind === "subagent");
	assert.equal(childUsage.length, 4, "Expected one subagent usage entry per child in parent JSONL");
	assert(childUsage.every(e => e.usage.totalTokens > 0 && typeof e.note === "string" && e.note.startsWith("Agent ")));
	const parentOnlyTokens = records(original)
		.filter(e => e.type === "message" && e.message.role === "assistant")
		.reduce((sum, e) => sum + (e.message.usage?.totalTokens ?? 0), 0);
	assert(wire.state.stats.tokens.total > parentOnlyTokens,
		`Expected parent stats (${wire.state.stats.tokens.total}) to include subagent tokens (parent-only=${parentOnlyTokens})`);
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

await offlineCase("a subagent runs on the model and thinking level its assignment names, validated before any child starts", async c => {
	const root = nonce(), alternate = c.model + "-second";
	const scout = "scout " + nonce(), plain = "plain " + nonce();
	const bodies = new Map();
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (!input.includes(root)) {
			const name = input.includes(scout) ? "Scout" : input.includes(plain) ? "Plain" : undefined;
			assert(name, "Unexpected child request");
			bodies.set(name, body);
			return "Summary " + name;
		}
		if (body.messages.length === 1) return call("task", { tasks: [
			{ name: "Scout", task: scout, model: "fixture/" + alternate, thinking: "low" },
			{ name: "Plain", task: plain },
		] });
		if (body.messages.length === 3) return call("task", { tasks: [{ name: "Typo", task: "typo " + nonce(), model: "fixture/missing" }] });
		return "checked";
	};
	const wire = await c.start({ cycleModels: true });
	assert.equal(await wire.turn(root), "checked");
	const [first, second] = wire.messages.filter(m => m.role === "toolResult" && m.toolName === "task");
	assert.deepEqual(JSON.parse(textOf(first)).map(r => [r.name, r.status, r.model]),
		[["Scout", "completed", "fixture/" + alternate], ["Plain", "completed", undefined]]);
	assert.equal(bodies.get("Scout").model, alternate);
	assert.equal(bodies.get("Plain").model, c.model);
	assert.equal(bodies.get("Scout").thinking.type, "enabled");
	assert(bodies.get("Scout").thinking.budget_tokens < bodies.get("Plain").thinking.budget_tokens, "the lighter thinking level must reach the provider");
	assert(second.isError);
	assert(textOf(second).includes('Unknown or unavailable model "fixture/missing"'));
	assert(textOf(second).includes("fixture/" + c.model));
	assert.equal(c.requests.length, 5, "an unavailable model must not start any child");
	assert.equal(wire.activity.agents.length, 2);
	const usage = records(wire.state.sessionFile).filter(e => e.type === "usage" && e.kind === "subagent");
	assert.deepEqual(usage.map(e => e.model).sort(), [alternate, c.model].sort(), "each child's cost is attributed to the model that ran it");
}, { maxRequests: 5 });

await offlineCase("roles from user and project files shape children, can only narrow tools and are listed to the model", async c => {
	const root = nonce(), alternate = c.model + "-second", persona = "persona " + nonce();
	const tasks = ["Scout", "Writer", "Granted", "Label"].map(name => ({ name, task: name.toLowerCase() + " " + nonce() }));
	await mkdir(join(c.profile, "agents"), { recursive: true });
	await mkdir(join(c.cwd, ".pi", "agents"), { recursive: true });
	await writeFile(join(c.profile, "agents", "scout.md"),
		`---\ndescription: Fast read-only explorer\nmodel: fixture/${alternate}\nthinking: low\ntools: [read, grep, bash]\n---\nYou are a scout. ${persona}\n`);
	await writeFile(join(c.profile, "agents", "broken.md"), "no frontmatter\n");
	await writeFile(join(c.cwd, ".pi", "agents", "writer.md"), "---\ndescription: Careful editor\ntools: [read, edit, write]\n---\nEdit carefully.\n");
	const bodies = new Map();
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (!input.includes(root)) {
			const task = tasks.find(t => input.includes(t.task));
			assert(task, "Unexpected child request");
			bodies.set(task.name, body);
			return "Summary " + task.name;
		}
		if (body.messages.length === 1) {
			const { description } = body.tools.find(tool => tool.name === "task");
			assert(description.includes(`- scout: Fast read-only explorer [model fixture/${alternate}; thinking low; tools read, grep, bash]`), description);
			assert(description.includes("- writer: Careful editor [tools read, edit, write]"), description);
			assert(!description.includes("broken"), "an invalid role is not offered to the model");
			return call("task", { tasks: [
				{ ...tasks[0], agent: "scout" },
				{ ...tasks[1], agent: "writer" },
				{ ...tasks[2], agent: "writer", tools: ["read", "write"] },
				{ ...tasks[3], agent: "Researcher" },
			] });
		}
		if (body.messages.length === 3) return call("task", { tasks: [{ name: "Broken", task: "broken " + nonce(), agent: "broken" }] });
		return "checked";
	};
	const wire = await c.start({ cycleModels: true });
	assert.equal(await wire.turn(root), "checked");
	const [first, second] = wire.messages.filter(m => m.role === "toolResult" && m.toolName === "task");
	assert.deepEqual(JSON.parse(textOf(first)).map(r => [r.name, r.status, r.role, r.model]), [
		["Scout", "completed", "scout", "fixture/" + alternate],
		["Writer", "completed", "writer", undefined],
		["Granted", "completed", "writer", undefined],
		["Label", "completed", undefined, undefined],
	]);
	const names = name => requestToolNames(bodies.get(name)).sort();
	assert.deepEqual(names("Scout"), ["grep", "read"], "a role can only narrow what the parent granted");
	assert.deepEqual(names("Writer"), ["read"], "write and edit still need an explicit grant");
	assert.deepEqual(names("Granted"), ["read", "write"]);
	assert.deepEqual(names("Label"), ["find", "grep", "ls", "read"], "an agent that names no role is only a label");
	assert.equal(bodies.get("Scout").model, alternate);
	assert.equal(bodies.get("Writer").model, c.model);
	assert.equal(bodies.get("Scout").thinking.type, "enabled");
	assert(bodies.get("Scout").thinking.budget_tokens < bodies.get("Label").thinking.budget_tokens, "the role's thinking level must reach the provider");
	const system = name => JSON.stringify(bodies.get(name).system);
	assert(system("Scout").includes(persona) && system("Scout").includes("Subagent role: scout"));
	assert(system("Writer").includes("Edit carefully."));
	assert(!system("Label").includes("Subagent role") && !system("Label").includes(persona));
	assert(second.isError);
	assert(textOf(second).includes('Role "broken" is invalid: broken.md: description is required'), textOf(second));
	assert.equal(c.requests.length, 7, "an invalid role must not start any child");
	assert.equal(wire.activity.agents.length, 4);
}, { maxRequests: 7 });

await offlineCase("isolated subagents write in their own git worktrees, report what changed and cannot touch the parent checkout", async c => {
	const root = nonce();
	const tasks = ["Writer", "Idle", "Stray"].map(name => ({ name, task: name.toLowerCase() + " " + nonce() }));
	const git = await repository(c);
	const escape = join(c.cwd, "escaped.txt");
	const systems = new Map();
	const workingDirectory = name => /<cwd>\n(.*)\n<\/cwd>/.exec(typeof systems.get(name) === "string" ? systems.get(name) : systems.get(name).map(block => block.text ?? "").join("\n"))?.[1];
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (!input.includes(root)) {
			const task = tasks.find(t => input.includes(t.task));
			assert(task, "Unexpected child request");
			systems.set(task.name, body.system);
			if (body.messages.length > 1 || task.name === "Idle") return "Summary " + task.name;
			return task.name === "Writer" ? call("write", { path: "created.txt", content: "from the worktree\n" }) : call("write", { path: escape, content: "outside\n" });
		}
		if (body.messages.length === 1) return call("task", { isolation: "worktree", tools: ["read", "write"], tasks });
		return "checked";
	};
	const wire = await c.start();
	assert.equal(await wire.turn(root), "checked");
	const [result] = wire.messages.filter(m => m.role === "toolResult" && m.toolName === "task");
	const [writer, idle, stray] = JSON.parse(textOf(result));
	assert.equal(writer.worktree.changed, true, textOf(result));
	assert.deepEqual(writer.worktree.files, ["created.txt"]);
	assert.match(writer.worktree.branch, /^pi-subagent\//);
	assert.deepEqual(idle.worktree, { changed: false });
	assert.deepEqual(stray.worktree, { changed: false }, "a refused write leaves nothing to keep");
	const area = join(childDir(c, wire.id), "worktrees");
	assert.deepEqual(readdirSync(area), [writer.id], "only the worktree with changes is kept, and no bookkeeping is left behind");
	assert.equal(readFileSync(join(writer.worktree.path, "created.txt"), "utf8"), "from the worktree\n");
	assert.equal(git("show", writer.worktree.branch + ":created.txt"), "from the worktree");
	assert(!existsSync(join(c.cwd, "created.txt")), "the parent checkout must not see the child's file");
	assert(!existsSync(escape), "an absolute path into the parent checkout must be refused");
	assert.equal(git("status", "--porcelain"), "");
	assert.equal(git("worktree", "list", "--porcelain").split("\n\n").filter(Boolean).length, 2);
	const inside = value => value?.replaceAll("\\", "/").startsWith(area.replaceAll("\\", "/") + "/");
	assert.equal(workingDirectory("Writer"), writer.worktree.path.replaceAll("\\", "/"), "the child is told it works in its worktree");
	assert(tasks.every(t => inside(workingDirectory(t.name))));
	const history = await transcript(wire, writer.id);
	assert(!history.unavailable && history.messages.some(m => m.role === "toolResult" && textOf(m).includes("created.txt")), "the transcript stays filed under the parent's workspace");
	assert.equal(records(join(childDir(c, wire.id), writer.id + ".jsonl"))[0].cwd, c.cwd);
	assert(wire.activity.agentEvents.some(e => e.id === writer.id && e.name === "diagnostic" && e.detail.includes(writer.worktree.branch)));
	assert.equal(c.requests.length, 7);
}, { maxRequests: 7 });

await offlineCase("a crashed worker's isolated subagent keeps its work: the reopened session commits it to a branch and says so", async c => {
	const root = nonce(), again = nonce();
	const task = { name: "Orphan", task: "orphan " + nonce() };
	const git = await repository(c);
	const release = Promise.withResolvers();
	c.reply = async body => {
		if (JSON.stringify(body.messages).includes(again)) return "reopened";
		if (JSON.stringify(body.messages).includes(root)) return body.messages.length > 1 ? "cancelled" : call("task", { isolation: "worktree", tools: ["read", "write"], tasks: [task] });
		if (body.messages.length === 1) return call("write", { path: "unsaved.txt", content: "unsaved work\n" });
		await release.promise;
		return "too late";
	};
	let wire = await c.start();
	try {
		await wire.submit(root);
		// The third request is the child's second, so its write has already landed in the worktree.
		await wire.wait(() => c.requests.length === 3 && wire.activity.agents.length === 1, "the child is running with an unsaved file");
		const [{ id }] = wire.activity.agents;
		const area = join(childDir(c, wire.id), "worktrees");
		assert.deepEqual(readdirSync(area).sort(), [id, id + ".json"], "the worktree is recorded alongside it");
		const key = createHash("sha256").update(wire.id).digest("hex");
		const pid = JSON.parse(readFileSync(join(c.data, "pi", "ownership", key + ".owner"), "utf8")).pid;
		assert(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
		assert.equal(JSON.parse(readFileSync(join(area, id + ".json"), "utf8")).pid, pid, "the record names the worker that owns it");
		process.kill(pid, "SIGKILL");
		await wire.wait(() => !wire.state.isStreaming && wire.activity.agents.some(a => a.status === "interrupted"), "interrupted");
		assert.deepEqual(git("branch", "--list", "pi-subagent/*"), "", "nothing is committed while the crashed worker's tree is untouched");
		const count = c.requests.length;
		release.resolve();
		wire = await c.restart();
		// A reopened session only browses history; the orphan is dealt with once it is live again.
		assert.equal(await wire.turn(again), "reopened");
		await wire.wait(() => wire.activity.agentEvents?.some(e => e.id === id && e.name === "diagnostic" && e.detail.includes("pi-subagent/")), "the orphan is recovered");
		const { detail } = wire.activity.agentEvents.find(e => e.id === id && e.name === "diagnostic");
		const branch = /branch (pi-subagent\/\S+)/.exec(detail)?.[1];
		assert(branch, detail);
		assert.equal(git("show", branch + ":unsaved.txt"), "unsaved work");
		assert.deepEqual(readdirSync(area), [id], "the work is kept and no record is left");
		assert.equal(readFileSync(join(area, id, "unsaved.txt"), "utf8"), "unsaved work\n");
		assert(!existsSync(join(c.cwd, "unsaved.txt")));
		assert.equal(git("status", "--porcelain"), "");
		assert.equal(c.requests.length, count + 1, "recovery itself makes no model request");
	} finally { release.resolve(); }
}, { maxRequests: 4 });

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

await offlineCase("subagent summary falls back when the final assistant message has no text", async c => {
	const root = nonce();
	let childStep = 0;
	c.reply = body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(root)) {
			if (body.messages.length === 1) return call("task", { tasks: [{ name: "SilentEnd", task: "do work", tools: ["ls"] }] });
			assert(input.includes("Completed without final text output"), "Expected explicit fallback summary, got: " + input);
			return "parent acknowledged";
		}
		return childStep++ === 0 ? "   " : "done";
	};
	const wire = await c.start();
	assert.equal(await wire.turn(root), "parent acknowledged");
});

await offlineCase("subagents default to read-only tools and enforce maxTurns and timeoutMs", async c => {
	const root = nonce(), proof = nonce();
	await writeFile(join(c.cwd, "proof.txt"), proof);
	const hang = Promise.withResolvers();
	let loopCount = 0;
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(root)) {
			if (body.messages.length === 1) {
				return call("task", { tasks: [
					{ name: "DefaultRO", task: "Check default tools" },
					{ name: "ExplicitWrite", task: "Check explicit write", tools: ["read", "write"] },
				] });
			}
			if (body.messages.length === 3) {
				return call("task", { maxTurns: 2, tasks: [{ name: "Looper", task: "Keep reading proof.txt" }] });
			}
			if (body.messages.length === 5) {
				return call("task", { timeoutMs: 1000, tasks: [{ name: "Slow", task: "Wait forever" }] });
			}
			assert(input.includes("timed out"), "Expected timeout reason in parent toolResult: " + input);
			return "all checks complete";
		}
		if (input.includes("Check default tools")) {
			assert.deepEqual(requestToolNames(body).sort(), ["find", "grep", "ls", "read"],
				"Subagents must default to read-only tools when tools is omitted");
			return "ro verified";
		}
		if (input.includes("Check explicit write")) {
			assert.deepEqual(requestToolNames(body).sort(), ["read", "write"]);
			return "write verified";
		}
		if (input.includes("Keep reading proof.txt")) {
			loopCount++;
			return read("proof.txt");
		}
		if (input.includes("Wait forever")) {
			await hang.promise;
			return "never";
		}
		return "unexpected";
	};
	const wire = await c.start();
	try {
		assert.equal(await wire.turn(root), "all checks complete");
		assert.equal(loopCount, 2, "maxTurns=2 must stop before a 3rd model request");
		const looper = wire.activity.agents.find(a => a.title === "Looper");
		assert.equal(looper?.status, "failed");
		assert.match(looper?.error ?? "", /turn limit/i);
		const slow = wire.activity.agents.find(a => a.title === "Slow");
		assert.equal(slow?.status, "failed");
		assert.match(slow?.error ?? "", /timed out/i);
	} finally { hang.resolve(); }
});

await offlineCase("subagent turn and time limits hand the parent the child's last partial output", async c => {
	const root = nonce(), proof = nonce(), early = nonce(), late = nonce(), streamed = nonce();
	await writeFile(join(c.cwd, "proof.txt"), proof);
	const hang = Promise.withResolvers(), results = [];
	let turns = 0;
	c.reply = body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(root)) {
			if (body.messages.length === 1) return call("task", { maxTurns: 2, tasks: [{ name: "Looper", task: "Keep reading proof.txt" }] });
			const result = body.messages.flatMap(m => m.content).findLast(block => block.type === "tool_result");
			results.push(JSON.parse(typeof result.content === "string" ? result.content : textOf(result))[0]);
			if (body.messages.length === 3) return call("task", { timeoutMs: 1000, tasks: [{ name: "Slow", task: "Stream then stall" }] });
			return "limits reported";
		}
		if (input.includes("Keep reading proof.txt")) return { blocks: ["notes " + (turns++ ? late : early), read("proof.txt")] };
		return { blocks: [{ text: "streamed " + streamed, hold: hang.promise }] };
	};
	const wire = await c.start();
	try {
		assert.equal(await wire.turn(root), "limits reported");
		const [looper, slow] = results;
		assert.equal(looper.status, "failed");
		assert.match(looper.summary, /^Subagent reached turn limit \(2\)\n\nPartial output before stopping:\n/);
		assert(looper.summary.includes(late) && !looper.summary.includes(early), "Only the child's last text may be returned: " + looper.summary);
		assert.equal(slow.status, "failed");
		assert.match(slow.summary, /^Subagent timed out after 1000ms\n\nPartial output before stopping:\n/);
		assert(slow.summary.includes(streamed), "Text streamed before the deadline was lost: " + slow.summary);
		// The recorded failure stays the bare limit reason.
		assert.equal(wire.activity.agents.find(a => a.title === "Looper")?.error, "Subagent reached turn limit (2)");
		assert.equal(wire.activity.agents.find(a => a.title === "Slow")?.error, "Subagent timed out after 1000ms");
	} finally { hang.resolve(); }
});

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
