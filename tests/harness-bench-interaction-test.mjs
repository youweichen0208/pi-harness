import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEvalRelay } from "../evals/harness-bench/lib/relay.mjs";
import { prepareTaskWorkspace, taskPaths } from "../evals/harness-bench/lib/workspace.mjs";
import { sendAnthropicSse, toolUse } from "../evals/harness-bench/lib/dry-run-model.mjs";
import { TraceRecorder } from "../evals/harness-bench/lib/trace.mjs";
import { bench } from "../evals/harness-bench/lib/build.mjs";
import { startTarget } from "../evals/harness-bench/lib/target.mjs";
import { openNative } from "../evals/harness-bench/lib/runner-native.mjs";
import { openHarness } from "../evals/harness-bench/lib/runner-harness.mjs";

const docker = process.argv.includes("--docker");
async function run(t, arm, handler, taskId = "t1-quick-fix") {
	const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pi-q-")));
	t.after(() => rmSync(tmp, { recursive: true, force: true }));
	const cwd = join(tmp, "repo"), artifactDir = join(tmp, "out");
	mkdirSync(artifactDir);
	prepareTaskWorkspace(taskPaths(bench, taskId).repoDir, cwd);
	const trace = new TraceRecorder(join(artifactDir, "trace.jsonl"));
	const relay = await startEvalRelay({ socketPath: docker ? join(tmp, "r.sock") : undefined, timeoutMs: 45000, arm, dryRunHandler: handler });
	try {
		const target = await startTarget({ docker, cwd, relay, arm, model: "fixture" });
		try {
			const runner = await (arm === "N" ? openNative : openHarness)({ target, relay, trace });
			try {
				const result = await runner.stage({ prompt: "Implement the specified changes", trace, artifactDir });
				return { result, events: trace.events, relay, cwd, artifactDir };
			} catch (error) {
				console.error(trace.events.slice(-6));
				throw error;
			} finally { await runner.close(artifactDir); }
		} finally { await target.close(); }
	} finally { await relay.close(); }
}
for (const arm of ["N", "C"]) {
	test(arm + " has zero additional requests or tools on the fifth question", { timeout: 90000 }, async t => {
		const inputs = [];
		const { result, events, relay, cwd } = await run(t, arm, (payload, res, { seq }) => {
			inputs.push(JSON.stringify(payload.messages.at(-1)));
			sendAnthropicSse(res, payload.model, [seq > 5 ? toolUse("write", { path: "forbidden", content: "bad" }) :
				{ type: "text", text: "Next?" }]);
		});
		assert.equal(result.end, "interaction-limit");
		assert.equal(result.interactions, 4);
		assert.equal(relay.requests, 5);
		assert.equal(relay.rejected, 0);
		assert.equal(existsSync(join(cwd, "forbidden")), false);
		assert.equal(events.filter(e => e.type === "tool_start").length, 0);
		assert.ok(events.some(e => e.type === "agent_settled"));
		assert.ok(inputs.slice(1).every(line => line.includes("请根据需求自行判断")));
	});
}
