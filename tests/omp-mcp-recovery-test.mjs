import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { mcpFixture } from "./lib/omp-scenarios.mjs";
import { call, nonce } from "./lib/omp-case-utils.mjs";
import { resultFor, textOf, toolName } from "./lib/omp-workbench.mjs";

await offlineCase("mcp-recovery", async c => {
	const { code, log } = await mcpFixture(c, { failOnce: true });
	const configPath = join(c.profile, "mcp.json");
	const config = await readFile(configPath, "utf8");
	let name;
	c.reply = (body, n) => {
		const last = JSON.stringify(body.messages.at(-1));
		if (n === 1) {
			name = toolName(body.tools.find(t => t.name.endsWith("fixture_code"))?.name);
			assert(name);
			assert(!JSON.stringify(body).includes(code));
			return call(name, {});
		}
		if (n === 2) {
			assert(last.includes("Fixture temporarily unavailable"));
			return call(name, {});
		}
		if (n === 3) {
			assert(last.includes(code));
			return code;
		}
	};
	const wire = await c.start();
	assert.equal(await wire.turn("Ask the fixture for its code, retry once if unavailable."), code);
	const bad = resultFor(wire.messages, name, { failed: true, contains: "temporarily unavailable" });
	const good = resultFor(wire.messages, name, { contains: code });
	assert.notEqual(bad.toolCallId, good.toolCallId);
	assert.equal((await readFile(log, "utf8")).match(/tools\/call fixture_code/g)?.length, 2);
	assert.equal(await readFile(configPath, "utf8"), config);
	c.evidence.push("MCP failure and retry observed by both peers, no configuration mutation");
});

await offlineCase("tool-commands", async c => {
	const code = nonce();
	await writeFile(join(c.cwd, "tree.js"), 'audit("' + code + '");\n');
	c.reply = (body, n) => {
		if (n === 1) {
			assert(!body.tools.some(t => toolName(t.name) === "ast_grep"), "Command must be absent from direct tool list");
			return call("bash", { command: "ast_grep --help" });
		}
		if (n === 2) return call("bash", { command: "ast_grep --json '" + JSON.stringify({ pat: "audit($ARG)", path: "tree.js" }) + "'" });
		if (n === 3) return code;
	};
	const wire = await c.start({ settings: { tools: { commands: true }, astGrep: { enabled: true } } });
	assert.equal(await wire.turn("Discover the mounted AST command and run it on tree.js."), code);
	const help = resultFor(wire.messages, "bash", { contains: "ast_grep" });
	assert.match(textOf(help), /--pat|usage/i);
	const output = resultFor(wire.messages, "bash", { contains: code });
	assert.notEqual(help.toolCallId, output.toolCallId);
	c.evidence.push("tool absent from direct schema, native shell help and AST output verified");
});
