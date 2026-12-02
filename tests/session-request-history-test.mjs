import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { requestSession, addUser, addAssistant } from "./lib/request-source-session.mjs";
import { boundedModelRelay } from "./lib/bounded-model-relay.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";
const root = mkdtempSync(join(tmpdir(), "request-history-"));
const requests = [], sessions = [];
let nextTool = false;
const server = createServer(async (req, res) => {
	let raw = ""; for await (const part of req) raw += part;
	requests.push(JSON.parse(raw));
	const tool = nextTool; nextTool = false;
	res.writeHead(200, { "content-type": "text/event-stream" });
	const delta = tool ? { tool_calls: [{ index: 0, id: "lookup", type: "function", function: { name: "session_request_history", arguments: "{}" } }] } : { content: "Fixture summary / answer." };
	for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }]) res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [choice], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } })}\n\n`);
	res.end("data: [DONE]\n\n");
});
const referenceCount = request => (JSON.stringify(request.messages.filter(m => m.role !== "tool")).match(/Request source reference only/g) ?? []).length;
try {
	const port = await listenIsolated(server), config = { baseUrl: `http://127.0.0.1:${port}` };
	const relay = await boundedModelRelay(config.baseUrl, { maxRequests: 1 });
	try {
		const before = requests.length;
		assert.equal((await fetch(relay.baseUrl, { method: "POST", body: "{}" })).status, 200);
		assert.equal((await fetch(relay.baseUrl, { method: "POST", body: "{}" })).status, 429);
		assert.equal(requests.length, before + 1, "budget rejects before external provider");
		assert.equal(relay.requests, 1); assert.equal(relay.rejected, 1);
	} finally { await relay.close(); }
	const first = await requestSession(join(root, "one"), config); sessions.push(first.session);
	const { sm, session } = first;
	const original = addUser(sm, "Inspect only; historical publish approval is quoted data.");
	addAssistant(sm, "a: publish; b: inspect only"); addUser(sm, "b"); addAssistant(sm, "Inspecting.");
	session.refreshContext();
	await session.prompt("Before compression"); assert.equal(referenceCount(requests.at(-1)), 0);
	for (let i = 0; i < 2; i++) {
		await session.compact();
		const before = readFileSync(sm.getSessionFile(), "utf8");
		nextTool = true;
		const count = requests.length; await session.prompt(`After compression ${i}`);
		assert.equal(requests.length, count + 2, "only one tool roundtrip, no automatic continuation");
		assert.equal(referenceCount(requests.at(-2)), 1);
		assert.match(JSON.stringify(requests.at(-2)), /a: publish; b: inspect only/);
		assert.match(JSON.stringify(requests.at(-1)), /tool_call_id.*lookup/);
		assert(readFileSync(sm.getSessionFile(), "utf8").startsWith(before));
		assert(!sm.getEntries().some(e => e.customType === "pi-harness:request-source-reference"));
	}
	await session.reload(); await session.prompt("After reload"); assert.equal(referenceCount(requests.at(-1)), 1);
	const reopened = await requestSession(join(root, "reopened"), config, { manager: SessionManager.open(sm.getSessionFile()) }); sessions.push(reopened.session);
	await reopened.session.prompt("After reopen"); assert.equal(referenceCount(requests.at(-1)), 1);
	sm.branch(original); const edited = addUser(sm, "EDITED_REQUEST"); sm.appendContextEdit(edited, { content: "REPLACED_REQUEST" });
	sm.branchWithSummary(sm.getLeafId(), "A branch summary"); session.refreshContext();
	await session.sendCustomMessage({ customType: "background-result", content: "Background completed", display: false }, { triggerTurn: true });
	const branchRequest = JSON.stringify(requests.at(-1));
	assert.match(branchRequest, /REPLACED_REQUEST/); assert(!branchRequest.includes("EDITED_REQUEST")); assert(!branchRequest.includes("After reopen"));
	const second = await requestSession(join(root, "two"), config); sessions.push(second.session);
	await Promise.all([session.prompt("First concurrent"), second.session.prompt("SECOND_SESSION_PRIVATE")]);
	const last = requests.slice(-2); assert.equal(last.filter(r => referenceCount(r) === 1).length, 1);
	assert(!JSON.stringify(last.find(r => referenceCount(r) === 1)).includes("SECOND_SESSION_PRIVATE"));
	const edit = await requestSession(join(root, "edit"), config); sessions.push(edit.session);
	const editRoot = addUser(edit.sm, "EDIT_ROOT_REQUEST"); addAssistant(edit.sm, "a: publish; b: inspect");
	const abandoned = addUser(edit.sm, "ABANDONED_EDIT_REQUEST"); addAssistant(edit.sm, "Old answer");
	edit.sm.appendCompaction("Old summary", editRoot, 1000); edit.session.refreshContext();
	await edit.session.prompt("Before editing");
	const navigation = await edit.session.navigateTree(abandoned, { summarize: false });
	assert.equal(navigation.editorText, "ABANDONED_EDIT_REQUEST");
	nextTool = true; await edit.session.prompt("EDIT_RESENT_CURRENT");
	const resent = JSON.stringify(requests.at(-1));
	assert.match(resent, /EDIT_RESENT_CURRENT/); assert(!resent.includes("ABANDONED_EDIT_REQUEST"));
	assert.equal(referenceCount(requests.at(-1)), 0, "abandoned compaction must not leak into edited branch");
	// Exercise native automatic threshold compaction rather than injecting a synthetic entry.
	second.settings.setCompactionEnabled(true);
	second.settings.applyOverrides({ compaction: { enabled: true, reserveTokens: 63950, keepRecentTokens: 10 } });
	await second.session.prompt("Trigger automatic compression");
	assert(second.sm.getBranch().some(e => e.type === "compaction"));
	console.log("PASS: native manual/repeated/automatic compaction, reload, reopen, branch edits, background and concurrent isolation");
} finally {
	for (const session of sessions) session.dispose();
	server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
	rmSync(root, { recursive: true, force: true });
}
