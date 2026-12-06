import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { handoffContextExtension, handoffReadInstruction, handoffReadTool, handoffReadToolDefinition, stageHandoff, validateHandoffWindow } from "../dist/server/handoff.js";
import { requestSession, addUser } from "./lib/request-source-session.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "handoff-"));
const requests = [];
const server = createServer(async (req, res) => {
	let raw = "";
	for await (const chunk of req) raw += chunk;
	const body = JSON.parse(raw);
	requests.push(body);
	res.writeHead(200, { "content-type": "text/event-stream" });
	if (JSON.stringify(body.messages).includes(handoffReadInstruction)) {
		const chunks = [
			{ role: "assistant", content: "" },
			{ tool_calls: [{ index: 0, id: `handoff-${requests.length}`, type: "function", function: { name: handoffReadTool, arguments: "{}" } }] },
		];
		for (const [index, delta] of chunks.entries()) res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: index === chunks.length - 1 ? "tool_calls" : null }] })}\n\n`);
		res.end("data: [DONE]\n\n");
		return;
	}
	res.end('data: {"choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
try {
	const port = await listenIsolated(server);
	const config = { baseUrl: 'http://127.0.0.1:' + port };
	const source = SessionManager.create(root, root);
	const leafId = addUser(source, "SOURCE_PRIVATE_MARKER");
	for (const reopen of [false, true]) {
		const directory = join(root, String(reopen));
		mkdirSync(directory);
		const file = join(directory, "session.jsonl");
		const staged = stageHandoff(file, root, root, "SUMMARY_MARKER", { sessionId: source.getSessionId(), leafId });
		const before = requests.length;
		const { session } = await requestSession(root, config, { baseline: true, manager: reopen ? SessionManager.open(file) : staged,
			tools: [handoffReadTool], customTools: [handoffReadToolDefinition], factories: [{ name: "handoff-context", factory: handoffContextExtension }] });
		try {
			validateHandoffWindow(session, "SUMMARY_MARKER");
			assert.equal(requests.length, before);
			await session.prompt("NEXT_REQUEST_MARKER");
			assert.equal(requests.length, before + 2);
			const initial = JSON.stringify(requests[before].messages);
			assert(initial.includes(handoffReadInstruction) && initial.includes("NEXT_REQUEST_MARKER"));
			assert(!initial.includes("SUMMARY_MARKER") && !initial.includes("SOURCE_PRIVATE_MARKER"));
			const resumed = JSON.stringify(requests[before + 1].messages);
			for (const marker of ["SUMMARY_MARKER", "NEXT_REQUEST_MARKER"]) assert.equal(resumed.split(marker).length, 2);
			assert(!resumed.includes(handoffReadInstruction) && !resumed.includes("SOURCE_PRIVATE_MARKER"));
			assert.equal(existsSync(join(directory, "handoff.md")), false);
			assert.equal(readFileSync(join(directory, "archive.md"), "utf8"), "SUMMARY_MARKER");
		} finally { session.dispose(); }
	}
	const { session: crowded } = await requestSession(root, { ...config, contextWindow: 12000 }, {
		physicalProvider: "fixture", tools: ["large_schema"],
		factories: [{ name: "schema-budget", factory: pi => pi.registerTool({
			name: "large_schema", label: "test", description: "large schema", parameters: { type: "object", properties: { text: { type: "string", description: "x".repeat(50000) } } },
			execute: async () => ({ content: [], details: {} }),
		}) }],
	});
	try { assert.throws(() => validateHandoffWindow(crowded), /context-insufficient/); }
	finally { crowded.dispose(); }
	console.log("PASS physical requests after staging and reopening a handoff");
} finally {
	server.close();
	rmSync(root, { recursive: true, force: true });
}
