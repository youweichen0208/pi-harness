import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { nonce } from "./pi-case-utils.mjs";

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
	await writeFile(join(c.profile, "mcp.json"), JSON.stringify({ mcpServers: { audit: { exposure: "direct", command: process.execPath, args: [program, log] } } }));
	return { code, log };
}
