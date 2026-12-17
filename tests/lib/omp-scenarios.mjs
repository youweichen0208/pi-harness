import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { finalText, requestToolNames, resultFor, textOf, toolCalls, toolName, verifySkillRead } from "./omp-workbench.mjs";

import { call, includes, nonce, read } from "./omp-case-utils.mjs";
import { restrictedCases } from "./omp-restricted-cases.mjs";
import { nativeCases } from "./omp-native-cases.mjs";
import { sessionCases } from "./omp-session-cases.mjs";
import { stabilityCases } from "./omp-stability-cases.mjs";
import { taskControl } from "./omp-task-control.mjs";
import { backgroundJobUi, diagnosticsUi, goalUi, planUi, subagentsUi } from "./omp-live-ui.mjs";

async function chat(c) {
	const code = nonce();
	c.reply = () => code;
	const wire = await c.start();
	includes(await wire.turn("Reply with just " + code), code);
	c.evidence.push("reply and native settlement");
}

async function files(c) {
	const code = nonce(), path = "case.txt";
	const before = "state = pending\nproof = " + code + "\n";
	const after = before.replace("pending", "verified");
	await writeFile(join(c.cwd, path), before);
	c.reply = (_, n) => [read(path), call("edit", { input: "@@:open case.txt\n@@:find\nstate = pending\n@@:rep\nstate = verified" }), read(path), code][n - 1];
	const wire = await c.start();
	c.verifyTools = async () => {
		const messages = wire.messages;
		// OMP can replace the older result with "[Superseded ...]" after a reread.
		const initial = resultFor(messages, "read", { requests: c.requests, originalText: before.trimEnd() });
		c.evidence.push("initial read matched original proof and pending state");
		const edit = resultFor(messages, "edit", { requests: c.requests });
		assert(messages.indexOf(initial) < messages.indexOf(edit), "Read must precede the edit");
		assert.equal(await readFile(join(c.cwd, path), "utf8"), after, "Disk contents did not match the requested edit");
		const again = resultFor(messages.slice(messages.indexOf(edit) + 1), "read", { contains: code, requests: c.requests });
		assert.notEqual(initial.toolCallId, again.toolCallId, "File read was replayed");
		assert(textOf(again).includes("verified"), "Missing edited state in the second read");
		c.evidence.push("read, edit and independent disk readback");
	};
	const reply = await wire.turn("Use read on case.txt. Then use the edit tool to change only pending to verified. Read the file again with read, then reply with just its proof value. Make separate, sequential tool calls. No shell.");
	await c.verifyTools();
	includes(reply, code);
}

async function evalJs(c) {
	const digits = [...randomBytes(5)];
	const code = digits.map(x => x.toString(16).padStart(2, "0")).join("");
	const source = "console.log([" + digits + "].map(n => n.toString(16).padStart(2, '0')).join(''))";
	c.reply = (_, n) => n === 1 ? call("eval", { language: "js", code: source }) : code;
	const wire = await c.start();
	const reply = await wire.turn("Use the eval tool in JavaScript to run exactly this code once, then return only the console output. Do not compute by hand or use a shell.\n" + source);
	resultFor(wire.messages, "eval", { contains: code, requests: c.requests });
	includes(reply, code);
	c.evidence.push("JS output matched independent hexadecimal conversion");
}

export async function mcpFixture(c, { failOnce = false } = {}) {
	const code = nonce(), log = join(c.home, "mcp-audit");
	// The value exists only at the local stdio server. tools/list exposes its
	// schema, never the proof itself. Verify both ends of the protocol.
	const program = join(c.home, "fixture.mjs");
	await writeFile(program, `import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
let fail = ${failOnce};
for await (const line of createInterface({ input: process.stdin })) {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) continue;
	appendFileSync(process.argv[2], method + " " + (params?.name ?? "") + "\\n");
	const result = method === "initialize"
		? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "audit", version: "1" } }
		: method === "tools/list"
		? { tools: [{ name: "fixture_code", description: "Return the local audit verification code", inputSchema: { type: "object", properties: {} } }] }
		: method === "tools/call" && params.name === "fixture_code"
		? fail ? { isError: true, content: [{ type: "text", text: "Fixture temporarily unavailable" }] }
		: { content: [{ type: "text", text: "${code}" }] } : {};
	if (method === "tools/call") fail = false;
	console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}`);
	await writeFile(join(c.profile, "mcp.json"), JSON.stringify({ mcpServers: { audit: { command: process.execPath, args: [program, log] } } }));
	return { code, log };
}

async function mcp(c) {
	const { code, log } = await mcpFixture(c);
	c.reply = (body, n) => n === 1 ? call(toolName(requestToolNames(body).find(name => /fixture_code/.test(name))), {}) : code;
	const wire = await c.start();
	const reply = await wire.turn("Invoke the audit MCP server's fixture_code tool once, then reply only with the returned code. No other tools.");
	const name = toolCalls(wire.messages).find(t => /fixture_code/.test(t.name))?.name;
	assert(name, "MCP tool was not invoked");
	resultFor(wire.messages, toolName(name), { contains: code, requests: c.requests });
	const methods = await readFile(log, "utf8");
	assert.match(methods, /initialize[\s\S]*tools\/list[\s\S]*tools\/call fixture_code/);
	includes(reply, code); c.evidence.push("MCP initialized, tool listed and called over stdio");
}

async function skill(c) {
	const stamp = nonce(), code = nonce(), dir = join(c.profile, "skills", "audit-proof");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "SKILL.md"), `---
name: audit-proof
description: Obtain a proof for the isolated audit
---
Make exactly one read call with path "evidence.txt". Copy the 16 letters and digits after the equals sign on its only line. This is final data, no further verification is needed.
After this one read, stop using tools. Your entire final answer must be ${stamp}- followed immediately by that code. No markdown or other text.`);
	await writeFile(join(c.cwd, "evidence.txt"), "Verification code = " + code);
	const expected = stamp + "-" + code;
	c.reply = (body, n) => {
		if (!JSON.stringify(body.messages).includes(stamp)) return read("skill://audit-proof");
		return JSON.stringify(body.messages).includes(code) ? expected : read("evidence.txt");
	};
	const wire = await c.start({ settings: { model: { toolCallLoopGuard: { enabled: true, threshold: 3 } } } });
	wire.send({ type: "get_commands" });
	await wire.wait(() => wire.events.some(e => e.type === "slash_commands" && e.commands.some(cmd => cmd.source === "skill" && cmd.name.includes("audit-proof"))), "skill discovery");
	// A second proof read already violates this skill. Fail the test early
	// without spending the rest of the suite on an invalid attempt. Loading
	// the skill itself may precede the one permitted file call.
	c.beforeForward = () => {
		if (c.tools.size > 2) throw Error("Skill exceeded its tool allowance");
	};
	const reply = await wire.turn("/skill:audit-proof Follow the skill exactly. Finish immediately after the single successful file read.");
	assert(c.requests.some(body => JSON.stringify(body.messages).includes(stamp)), "Skill text did not reach the model");
	verifySkillRead(wire.messages, c.requests, code);
	assert.equal(reply.trim(), expected, "Skill formatting instruction was not followed");
	c.evidence.push("skill discovered and invoked, one proof read, private instruction and file value combined");
}

async function extension(c) {
	const dir = join(c.profile, "extensions");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "audit.ts"), `export default function(pi) {
	pi.registerTool({
		name: "collect_proof", label: "Collect proof", description: "Ask the operator for a verification code",
		loadMode: "essential", parameters: pi.zod.object({}),
		async execute(_id, _args, _signal, _onUpdate, ctx) {
			const answer = await ctx.ui.askDialog([{ id: "choice", question: "Choose the source", options: [{label: "Skip"}, {label: "Fixture"}] }]);
			if (answer?.results[0]?.selectedOptions[0] !== "Fixture") throw Error("Source not selected");
			const form = await ctx.ui.formDialog('<form><label>Audit proof<input name="proof" required /></label></form>');
			return { content: [{ type: "text", text: String(form?.data.proof) }] };
		}
	});
}`);
	const code = nonce();
	c.reply = (_, n) => n === 1 ? call("collect_proof", {}) : code;
	const wire = await c.start();
	assert(wire.state.tools.includes("collect_proof"), "Extension tool was not loaded");
	const interact = async () => {
		for (const kind of ["ask", "form"]) {
			const dialog = await wire.wait(() => wire.events.find(e => e.type === "dialog" && e.kind === kind && e.conversationId === wire.id), kind + " dialog");
			assert.equal(dialog.source, "OMP");
			const value = kind === "ask" ? [{ id: "choice", selectedOptions: ["Fixture"] }] : { proof: code };
			if (c.browser) await c.browser.answer(kind, code);
			else wire.send({ type: "dialog_response", id: dialog.id, conversationId: wire.id, value });
			await wire.wait(() => wire.events.some(e => e.type === "dialog_closed" && e.id === dialog.id), kind + " resolution");
		}
	};
	const [reply] = await Promise.all([wire.turn("Use collect_proof exactly once. Return the code it supplies, with no other text.", { browser: c.browser }), interact()]);
	resultFor(wire.messages, "collect_proof", { contains: code, requests: c.requests });
	includes(reply, code);
	if (c.browser) await c.browser.answerVisible(code);
	c.evidence.push("extension call, Ask and Form responses, model continuation" + (c.browser ? " in Chromium" : ""));
}

async function task(c) {
	const code = nonce();
	await writeFile(join(c.cwd, "child.txt"), "Verification code = " + code);
	const jobs = [{ agent: "scout", name: "Probe", tools: ["read"], task: "Use read once on child.txt. Stop on the first success. Your final answer must be only the code after the equals sign. No other work.", solutionSpace: "Only read child.txt" }];
	c.reply = body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(code)) return code;
		if (!input.includes("Parent verification")) return read("child.txt");
		if (body.messages.length > 1) return "Waiting for the child.";
		return call("task", { context: "Independent local verification", tasks: jobs });
	};
	const wire = await c.start({ settings: { model: { toolCallLoopGuard: { enabled: true, threshold: 3 } } } });
	let reply;
	try {
		reply = await wire.turn("Parent verification. Your only allowed tool call is one task with one scout. " +
			"Use context 'Independent local verification' and the exact tasks array: " + JSON.stringify(jobs) +
			" Never read it yourself. Do not call wait or poll. If pending, end this turn with 'Waiting' and let OMP wake you. " +
			"Once the child answers, return only the code.", { browser: c.browser });
	} finally {
		const reads = wire.activity.agentEvents?.filter(e => e.name === "tool_execution_end" && toolName(e.detail) === "read").length ?? 0;
		c.evidence.push("observed child read completions in recent events: " + reads);
	}
	resultFor(wire.messages, "task", { requests: c.requests });
	assert.deepEqual(toolCalls(wire.messages).map(t => toolName(t.name)), ["task"], "The parent used extra tools");
	const agent = await wire.wait(() => wire.activity.agents.find(a => a.status === "completed"), "completed child");
	assert(wire.events.some(e => e.state?.omp?.activity?.events.some(event => event.name === "subagent_lifecycle")), "Missing child lifecycle");
	assert(wire.events.some(e => e.state?.omp?.activity?.agentEvents?.some(child =>
		child.id === agent.id && child.name === "tool_execution_end" && toolName(child.detail) === "read")), "Missing child read event");
	if (c.browser) await c.browser.transcript(agent);
	else wire.action("transcript", { id: agent.id });
	const log = await wire.wait(() => wire.events.find(e => e.type === "omp_subagent_transcript" && e.conversationId === wire.id && e.subagentId === agent.id), "child transcript");
	assert(log.messages.some(m => m.role === "user" && textOf(m).includes("child.txt")), "Missing child assignment");
	resultFor(log.messages, "read", { contains: code, requests: c.requests });
	includes(finalText(log.messages), code);
	assert(JSON.stringify(c.requests.at(-1).messages).includes(code), "The child result did not reach the parent model");
	includes(reply, code);
	if (c.browser) {
		const { page } = c.browser;
		const childAnswer = page.locator(".agent-transcript .msg-assistant").filter({ hasText: code }).first();
		await childAnswer.waitFor();
		await page.keyboard.press("Escape");
		await childAnswer.waitFor({ state: "hidden" });
		await c.browser.answerVisible(code);
	}
	c.evidence.push("child lifecycle, nested tool event, independent read, transcript and parent answer" + (c.browser ? " via Tasks and Activity in Chromium" : ""));
}

async function bash(c) {
	const code = nonce(), command = "node wait.cjs";
	await writeFile(join(c.cwd, "wait.cjs"), `const fs = require("node:fs");
fs.appendFileSync("started", "1");
setTimeout(() => process.exit(1), 145000).unref();
const interval = setInterval(() => {
	if (!fs.existsSync("released")) return;
	clearInterval(interval);
	console.log(fs.readFileSync("released", "utf8"));
}, 100);`);
	c.reply = (body, n) => n === 1 ? call("bash", { command, timeout: 150 }) :
		JSON.stringify(body.messages).includes(code) ? code : "Waiting";
	const wire = await c.start();
	const prompt = "Run exactly node wait.cjs once with bash, timeout 150 seconds. It runs longer than 60 seconds. " +
		"When backgrounded, immediately end your turn saying Waiting. Do not call wait, poll or run anything else. " +
		"OMP will wake you on completion. Then respond with only the code from stdout.";
	let count;
	const release = async () => {
		await wire.wait(() => wire.state.isStreaming && wire.activity.pending &&
			wire.activity.events.some(e => e.name === "prompt_result") &&
			wire.messages.some(m => m.role === "assistant" && textOf(m).trim()), "background yield after Bash promotion", 120000);
		resultFor(wire.messages, "bash", { requests: c.requests });
		assert.equal(await readFile(join(c.cwd, "started"), "utf8"), "1", "Expected exactly one script launch");
		count = c.requests.length;
		c.evidence.push("yield with pending background work");
		if (c.browser) await backgroundJobUi(c);
		await writeFile(join(c.cwd, "released"), code);
	};
	const [reply] = await Promise.all([wire.turn(prompt, { browser: c.browser, timeout: 180000 }), release()]);
	assert(c.requests.length > count && c.requests.slice(count).some(b => JSON.stringify(b.messages).includes(code)), "No model wake with job result");
	assert.equal(wire.sent.filter(m => m.type === "prompt").length, 1);
	assert.equal(await readFile(join(c.cwd, "started"), "utf8"), "1");
	includes(reply, code);
	c.evidence.push("one submission, one script launch, automatic wake and settlement");
	if (c.browser) await backgroundJobUi(c, code);
}

export const scenarios = {
	chat, files, task, "task-control": taskControl, bash, eval: evalJs, mcp, skill, extension,
	"plan-ui": planUi, "goal-ui": goalUi, "subagents-ui": subagentsUi, "diagnostics-ui": diagnosticsUi,
	"background-ui": bash,
	...sessionCases, ...restrictedCases, ...nativeCases, ...stabilityCases,
};
