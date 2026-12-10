import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { scrubHostEnv } from "./lib/test-env.mjs";
scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-trace-perf-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
process.env.PI_WEB_DATA_DIR = join(root, "data");
process.env.PI_SNAPSHOT_TIMINGS = "summary";
mkdirSync(process.env.PI_CODING_AGENT_DIR);
writeFileSync(join(process.env.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ packages: [], cacheWarming: "off" }));
const { AgentService } = await import("../dist/server/agent-service.js");
const { startEventLoopObservation, eventLoopObservation } = await import("../dist/server/event-loop-observation.js");
const service = new AgentService(root, join(root, "data", "client-state.json"));
try {
	startEventLoopObservation();
	const wire = [];
	const cs = await service.attach("fixed-long-history", message => wire.push(message));
	const messages = Array.from({ length: 2000 }, (_, index) => ({ role: "user", content: [{ type: "text", text: `History ${index}: ${"fixed history content ".repeat(50)}` }], timestamp: index + 1 }));
	for (const message of messages) cs.session.sessionManager.appendMessage(message);
	cs.session.agent.state.messages = messages;
	cs.flushSnapshot(true);
	for (let burst = 0; burst < 10; burst++) {
		for (let item = 0; item < 3; item++) {
			const toolCallId = `tool-${burst}-${item}`;
			const result = { role: "toolResult", toolName: "read", toolCallId, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3000 + burst * 3 + item };
			cs.session.sessionManager.appendMessage(result);
			cs.session.agent.state.messages.push(result);
			cs.onEvent(cs.conv, { type: "tool_execution_end", toolName: "read", toolCallId, result, isError: false });
		}
		await sleep(80);
	}
	let reconciled = [];
	for (const msg of wire) {
		if (msg.type === "snapshot") reconciled = msg.state.messages;
		if (msg.type === "snapshot_delta") reconciled = [...reconciled, ...msg.appended];
	}
	cs.flushSnapshot(true);
	assert.deepEqual(reconciled, wire.at(-1).state.messages);
	assert.equal(reconciled.length, 2030);
	assert.equal(wire.filter(m => m.type === "tool_status").length, 30);
	const report = service.snapshotTimings().clients["fixed-long-history"];
	assert(report.marks.snapshot_total.count <= 15, "tool completions in each burst share a checkpoint");
	const max = report.marks.snapshot_total.maxMs;
	assert(max < 500, `snapshot max ${max}ms exceeds fixed-load 500ms budget`);
	const loop = eventLoopObservation();
	assert(loop && loop.p99Ms !== null, "process event-loop p99 must be sampled");
	console.log(JSON.stringify({ messages: 2000, textChars: messages.slice(0, 2000).reduce((sum, message) => sum + message.content[0].text.length, 0), snapshot: report.marks.snapshot_total, processObservation: loop }));
} finally { await service.disposeAll(); rmSync(root, { recursive: true, force: true }); }
