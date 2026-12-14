// Additional offline native-tool coverage. Never accept model settings here.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { call, nonce } from "./lib/omp-case-utils.mjs";
import { expandWork } from "./lib/chat-actions.mjs";
import { nativeCases } from "./lib/omp-native-cases.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";
import { finalText, resultFor, textOf, toolName } from "./lib/omp-workbench.mjs";

const { values } = parseArgs({ options: { debugpy: { type: "boolean" }, clangd: { type: "boolean" } } });

// Match each native result to its own call, next provider request and expanded
// browser card. A check of the final answer alone would miss stale tool output.
async function verifyCards(c, expected) {
	const { page } = c.browser;
	await expandWork(page);
	const history = c.wire.messages;
	const results = history.filter(m => m.role === "toolResult");
	assert.equal(c.requests.length, expected.length + 1);
	assert.deepEqual(results.map(m => toolName(m.toolName)), expected.map(([name]) => name));
	assert.equal(new Set(results.map(m => m.toolCallId)).size, results.length);
	for (const [i, [name, contains]] of expected.entries()) {
		const messages = history.slice(i ? history.indexOf(results[i - 1]) + 1 : 0, history.indexOf(results[i]) + 1);
		const result = resultFor(messages, name, { contains, requests: [c.requests[i + 1]] });
		assert.equal(result.toolCallId, results[i].toolCallId);
		const card = page.locator(`.execution-tool[data-tool-call-id="${result.toolCallId}"]`);
		await card.waitFor({ state: "attached" });
		const toggle = card.locator(".execution-line-head .execution-disclosure");
		await toggle.waitFor();
		assert.equal(await card.getAttribute("data-tool-state"), "success");
		assert.equal(await card.getAttribute("data-tool-name"), name);
		assert((await toggle.innerText()).trim(), "call has a readable label");
		if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
		await card.locator(".execution-output").filter({ hasText: contains }).waitFor();
	}
}

await offlineCase("native-search", async c => {
	const code = nonce(), path = "proof-" + nonce() + ".txt";
	await writeFile(join(c.cwd, path), `before\naudit ${code}\nafter\naudit ${code}\n`);
	await writeFile(join(c.cwd, "another.txt"), "audit another\n");
	c.reply = (_, n) => [
		call("glob", { path: "*.txt" }),
		call("grep", { pattern: "audit", path }),
		call("grep", { pattern: "absent", path }),
		call("grep", { pattern: "audit", path: "*.txt" }),
		code,
	][n - 1];
	const wire = await c.start();
	assert.equal(await wire.turn("Find the proof file. Check two patterns, then search both files.", { browser: c.browser }), code);
	await c.browser.answerVisible(code);
	const { page } = c.browser;
	await expandWork(page);
	const rows = page.locator('.execution-tool[data-tool-name="grep"]');
	assert.equal(await rows.count(), 3);
	for (const [i, count] of [2, 0, 3].entries()) {
		const row = rows.nth(i);
		assert.equal(await row.locator(".execution-verb").innerText(), "Searched");
		assert.equal(await row.locator(".execution-subject").innerText(), i === 1 ? "absent" : "audit");
		assert.equal(await row.locator(".execution-count").innerText(), count + " matches");
	}
	await verifyCards(c, [["glob", path], ["grep", code], ["grep", "No matches found"], ["grep", "audit another"]]);
	c.evidence.push("file discovery and match counts exclude headers and separators for one file, no matches and multiple files");
}, { browser: true });

await offlineCase("ast-edit", async c => {
	const code = nonce(), comment = nonce(), path = "tree.js";
	const original = `// audit("${comment}")\naudit("${code}");\n`;
	const updated = original.replace("\naudit(", "\nverified(");
	const file = join(c.cwd, path);
	await writeFile(file, original);
	const preview = call("ast_edit", { ops: [{ pat: "audit($ARG)", out: "verified($ARG)" }], paths: [path] });
	c.reply = async (_, n) => {
		// Staging either proposal and discarding the first must leave disk intact.
		assert.equal(await readFile(file, "utf8"), n < 5 ? original : updated);
		return [preview, call("reject", { reason: "Discard the first preview." }),
			preview, call("resolve", { reason: "Only the real call changes." }),
			call("ast_grep", { pat: "verified($ARG)", path }), code][n - 1];
	};
	const wire = await c.start({ settings: { astGrep: { enabled: true } } });
	assert.equal(await wire.turn("Discard one AST proposal, then apply it and query the renamed call.", { browser: c.browser }), code);
	assert.equal(await readFile(file, "utf8"), updated);
	await c.browser.answerVisible(code);
	await verifyCards(c, [
		["ast_edit", "Staged as a proposal"], ["reject", "Discarded:"], ["ast_edit", "Staged as a proposal"],
		["resolve", "Applied 1 replacement"], ["ast_grep", `verified("${code}")`],
	]);
	const summary = c.browser.page.locator(".change-summary");
	assert.equal(await summary.count(), 1);
	assert.deepEqual(await summary.locator(".change-summary-file .chat-file-name").allTextContents(), [path]);
	assert.equal(await summary.locator(".change-counts").count(), 0, "no invented counts for an AST result without a diff");
	c.evidence.push("staged AST edits, discard and apply, unchanged comment, disk and five browser cards");
}, { browser: true });

if (values.clangd) await offlineCase("clangd", async c => {
	await nativeCases.lsp(c);
	const reply = finalText(c.wire.messages);
	await c.browser.answerVisible(reply);
	await verifyCards(c, [["lsp", reply]]);
	c.evidence.push("symbol visible in the matching browser card");
}, { browser: true });

if (values.debugpy) await offlineCase("debugpy", async c => {
	// Launch only our own generated target. No attachment to existing processes.
	const code = nonce(), program = "case.py";
	await writeFile(join(c.cwd, program), `proof = "${code}"\nresult = proof.upper()\nprint(result)\n`);
	const actions = [
		{ action: "launch", adapter: "debugpy", program },
		{ action: "set_breakpoint", file: program, line: 2 },
		{ action: "continue" },
		{ action: "evaluate", expression: "proof" },
		{ action: "terminate" },
		{ action: "sessions" },
	];
	c.reply = (_, n) => n <= actions.length ? call("debug", actions[n - 1]) : code;
	const wire = await c.start();
	assert.equal(await wire.turn("Inspect proof at line 2 of case.py, stop the debugger, and verify it is closed.", { browser: c.browser }), code);
	const stopped = resultFor(wire.messages, "debug", { contains: "Stop reason: breakpoint" });
	assert.match(textOf(stopped), /case\.py:2:/);
	await c.browser.answerVisible(code);
	await verifyCards(c, [
		["debug", "Adapter: debugpy"], ["debug", "line 2: verified"], ["debug", "Stop reason: breakpoint"],
		["debug", `Result: '${code}'`], ["debug", "Debug session terminated."], ["debug", "No debug sessions."],
	]);
	c.evidence.push("debugpy launch, verified stop at line 2, variable lookup, termination and six browser cards");
}, { browser: true });
