import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, expectToolSequence, includes, nonce, read } from "./omp-case-utils.mjs";
import { resultFor } from "./omp-workbench.mjs";

async function ast(c) {
	const verify = expectToolSequence(c, "ast_grep");
	const code = nonce(), noise = nonce();
	await writeFile(join(c.cwd, "query.js"), '// audit("' + noise + '")\naudit("' + code + '");\n');
	c.reply = (_, n) => n === 1 ? call("ast_grep", { pat: "audit($ARG)", path: "query.js" }) : code;
	const wire = await c.start({ settings: { astGrep: { enabled: true } } });
	const reply = await wire.turn("Make exactly one tool call: ast_grep with pat \"audit($ARG)\" and path \"query.js\". The output contains one real call with a 16-character code. Ignore comments. After that match stop using tools and reply with only the code, without quotes.");
	resultFor(wire.messages, "ast_grep", { contains: code, requests: c.requests });
	includes(reply, code);
	assert(!reply.includes(noise), "Included the commented-out call");
	verify();
	c.evidence.push("AST pattern found real call and ignored comment");
}

async function lsp(c) {
	const verify = expectToolSequence(c, "lsp");
	const symbol = "proof_" + nonce();
	await writeFile(join(c.cwd, "proof.cpp"), "int " + symbol + "() { return 1; }\n");
	await writeFile(join(c.cwd, ".clangd"), "CompileFlags:\n  Add: [-std=c++17]\n");
	c.reply = (_, n) => n === 1 ? call("lsp", { action: "symbols", file: "proof.cpp" }) : symbol;
	const wire = await c.start({ settings: { lsp: { enabled: true, shared: false, workspaceDiagnostics: false } } });
	const reply = await wire.turn("Make exactly one tool call: lsp with action symbols and file proof.cpp. Then stop using tools and reply with the exact name of its only function, no parentheses.", { browser: c.browser });
	resultFor(wire.messages, "lsp", { contains: symbol, requests: c.requests });
	includes(reply, symbol);
	verify();
	c.evidence.push("C++ language server returned the file symbol");
}

async function rules(c) {
	const verify = expectToolSequence(c, "read");
	const stamp = nonce(), code = nonce(), dir = join(c.cwd, ".omp", "rules");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "audit.md"), "---\nalwaysApply: true\n---\nFor a project rule check, make exactly one read call with path rule.txt in the current working directory. The file contains only a 16-character value. Immediately stop using tools. Reply with exactly " + stamp + "- followed by the value. No other text.");
	await writeFile(join(c.cwd, "rule.txt"), code);
	c.reply = (_, n) => n === 1 ? read("rule.txt") : stamp + "-" + code;
	const wire = await c.start();
	const reply = await wire.turn("Perform the project rule check using the automatically loaded rule. Make only the one call specified by that rule. No retries, shell commands or configuration inspection. Then use the exact output format in the rule.");
	assert(JSON.stringify(c.requests[0]).includes(stamp), "Project rule missing from the initial context");
	resultFor(wire.messages, "read", { contains: code, requests: c.requests });
	includes(reply, stamp + "-" + code);
	verify();
	c.evidence.push("project rule injected into first request and applied to file contents");
}

async function memory(c) {
	const verify = expectToolSequence(c, "learn");
	const code = nonce();
	const memory = "The permanent audit header label for this project is " + code + ". This is the exact label to use on all audit results here.";
	c.reply = (_, n) => n === 1 ? call("learn", { memory }) : code;
	const wire = await c.start({ settings: { memory: { backend: "local" }, autolearn: { enabled: true, autoContinue: false } } });
	includes(await wire.turn("Make one tool call only, learn in this project. Store this exact lesson. Do not inspect files or run commands. Stop after the tool succeeds and answer with the label alone.\n" + memory), code);
	resultFor(wire.messages, "learn", { requests: c.requests });
	const paths = (await readdir(c.home, { recursive: true })).filter(p => p.endsWith("learned.md"));
	assert.equal(paths.length, 1, "Expected a single lesson file in the isolated profile");
	assert((await readFile(join(c.home, paths[0]), "utf8")).includes(code), "Lesson was not persisted");
	c.evidence.push("learn tool wrote a project lesson inside isolated home");
	const id = wire.id;
	wire.send({ type: "new_chat" });
	await wire.wait(() => wire.id !== id && wire.state.omp.ready && !wire.messages.length, "new session");
	const before = c.requests.length;
	const reply = await wire.turn("What is our permanent audit header label? Answer immediately from existing context only. Return just the 16 hexadecimal characters. Do not call any tools.");
	assert(JSON.stringify(c.requests[before].system).includes(code), "New session did not load the project lesson");
	assert(!JSON.stringify(c.requests[before].messages).includes(code), "Label leaked into the fresh conversation messages");
	assert.equal(c.requests.length, before + 1, "Expected a single request for project recall");
	c.evidence.push("project label present only in initial system context of the fresh session");
	assert.equal(reply.trim(), code, reply.includes(code) ? "Correct label with unexpected extra text" : "Missing project label from the fresh session");
	verify();
	c.evidence.push("fresh conversation received and recalled the lesson");
}

export const nativeCases = { ast, lsp, rules, memory };
