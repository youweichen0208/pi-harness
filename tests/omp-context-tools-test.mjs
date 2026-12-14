// Locked OMP and a local provider only. Verify the next model input and
// durable branch, since "tool succeeded" alone cannot prove a context change.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, nonce, read } from "./lib/omp-case-utils.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";
import { requestToolNames, resultFor, textOf, toolCalls, toolName } from "./lib/omp-workbench.mjs";

for (const rewind of [true, false]) {
	await offlineCase(rewind ? "checkpoint-rewind" : "context-rollover", async c => {
		const sample = nonce(), retained = nonce();
		await writeFile(join(c.cwd, "trial.txt"), sample + "\n" + "temporary log\n".repeat(800));
		const calls = rewind ? [
			call("checkpoint", { goal: "Inspect temporary log" }),
			read("trial.txt"),
			call("rewind", { report: retained }),
		] : [
			call("context_notes", { text: retained }),
			call("context_notes", {}),
			read("trial.txt"),
			call("new_context", {}),
		];
		const settings = rewind ? { checkpoint: { enabled: true } }
			: { compaction: { experimentalContextManagement: true, enabled: false, keepRecentTokens: 64 } };
		const wire = await c.start({ settings });
		const file = wire.state.sessionFile;
		c.reply = (body, n) => {
			const messages = JSON.stringify(body.messages);
			if (n === calls.length) assert(messages.includes(sample), "Missing exploratory read before transition");
			if (n <= calls.length) return calls[n - 1];
			assert(messages.includes(retained), "Missing report or context notes");
			assert(!messages.includes(sample), "Exploratory data survived in the model input");
			return "continued";
		};
		assert.equal(await wire.turn("Inspect the temporary file."), "continued");
		const entries = (await readFile(file, "utf8")).trim().split("\n").map(line => JSON.parse(line));
		const results = entries.map(e => e.message).filter(m => m?.role === "toolResult");
		assert.deepEqual(results.map(m => m.toolName), calls.map(t => t.name));
		assert(!results.some(m => m.isError));
		if (rewind) {
			assert(entries.some(e => e.type === "branch_summary" && JSON.stringify(e).includes(retained)));
			assert(entries.some(e => e.customType === "rewind-report"));
		} else {
			assert.equal(textOf(results[1]), retained);
			assert(entries.some(e => e.customType === "experimental_context_notes" && e.data.text === retained));
			assert(entries.some(e => e.type === "compaction" && e.details?.kind === "experimental-context-rollover"));
			for (const name of ["auto_compaction_start", "auto_compaction_end"])
				assert(wire.activity.events.some(e => e.name === name));
		}
		const resumed = await c.restart();
		assert.equal(resumed.id, wire.id);
		assert.equal(resumed.state.sessionFile, file);
		if (rewind) assert(!JSON.stringify(resumed.messages).includes(sample), "Resumed the discarded branch");
		assert.equal(await resumed.turn("Continue the current branch."), "continued");
		assert.equal(c.requests.length, calls.length + 2);
		c.evidence.push("successful native calls, branch journal, retained result without temporary input before and after restart");
	});
}

await offlineCase("managed-skill", async c => {
	const name = "skill-probe", existing = "authored-probe";
	const target = join(c.profile, "managed-skills", name, "SKILL.md");
	const authored = join(c.profile, "skills", existing, "SKILL.md");
	await mkdir(join(c.profile, "skills", existing), { recursive: true });
	const original = "---\nname: " + existing + "\ndescription: Local skill\n---\n" + nonce();
	await writeFile(authored, original);
	const first = nonce(), second = nonce();
	const create = { action: "create", name, description: "Local verification", body: first };
	const steps = [{ ...create, name: existing }, create, { ...create, action: "update", body: second }, { action: "delete", name }];
	c.reply = (_, n) => n % 2 ? call("manage_skill", steps[(n - 1) / 2]) : "checked";
	const wire = await c.start({ settings: { autolearn: { enabled: true, autoContinue: false } } });
	for (const [index, step] of steps.entries()) {
		const start = wire.messages.length;
		assert.equal(await wire.turn(step.action + " " + step.name), "checked");
		resultFor(wire.messages.slice(start), "manage_skill", { failed: index === 0, requests: c.requests });
		assert.equal(await readFile(authored, "utf8"), original);
		if (index === 0) await assert.rejects(readFile(join(c.profile, "managed-skills", existing, "SKILL.md")), { code: "ENOENT" });
		if (index === 1) assert((await readFile(target, "utf8")).includes(first));
		if (index === 2) {
			const body = await readFile(target, "utf8");
			assert(body.includes(second) && !body.includes(first));
		}
		if (index === 3) await assert.rejects(readFile(target), { code: "ENOENT" });
	}
	assert.equal(c.requests.length, 8);
	c.evidence.push("authored skill preserved on collision, isolated native skill created, updated and deleted");
});

// Use the bundled scout's own output contract. A completed task alone is
// insufficient: OMP can accept a result after repeated schema failures.
await offlineCase("structured-yield", async c => {
	const code = nonce();
	await writeFile(join(c.cwd, "child.txt"), code);
	const data = { summary: code, files: [{ path: "child.txt", description: "Project label" }], architecture: "Local file" };
	const job = { agent: "scout", name: "Collect", tools: ["read"], task: "Read child.txt and use yield to return the label.", solutionSpace: "Only read child.txt" };
	c.reply = (body, n) => {
		const known = JSON.stringify(body.messages).includes(code);
		if (requestToolNames(body).map(toolName).includes("yield")) return known ? call("yield", { data }) : read("child.txt");
		if (n === 1) return call("task", { context: "Get the project label", tasks: [job] });
		return known ? code : "Waiting for the child.";
	};
	const wire = await c.start({ settings: { task: { structured: true } } });
	assert.equal(await wire.turn("Parent requests a structured answer."), code);
	assert.deepEqual(toolCalls(wire.messages).map(t => toolName(t.name)), ["task"]);
	const agent = await wire.wait(() => wire.activity.agents.find(a => a.status === "completed"), "completed scout");
	wire.action("transcript", { id: agent.id });
	const log = await wire.wait(() => wire.events.find(e => e.type === "omp_subagent_transcript" &&
		e.conversationId === wire.id && e.subagentId === agent.id), "structured child transcript");
	const calls = toolCalls(log.messages);
	assert.deepEqual(calls.map(t => toolName(t.name)), ["read", "yield"]);
	resultFor(log.messages, "read", { contains: code, requests: c.requests });
	assert.deepEqual(JSON.parse(calls[1].argumentsText).data, data);
	assert.equal(textOf(resultFor(log.messages, "yield")), "Result submitted.");
	assert(wire.activity.agentEvents.some(e => e.id === agent.id && e.name === "tool_execution_end" && toolName(e.detail) === "yield"));
	assert(JSON.stringify(c.requests.at(-1).messages).includes(code));
	c.evidence.push("one scout, independent read, native structured yield accepted on first submission, parent received the result");
});
