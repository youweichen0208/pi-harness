import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEvalRelay } from "../evals/harness-bench/lib/relay.mjs";
import { prepareTaskWorkspace, taskPaths } from "../evals/harness-bench/lib/workspace.mjs";
import { createDryRunHandler } from "../evals/harness-bench/lib/dry-run-model.mjs";
import { TraceRecorder } from "../evals/harness-bench/lib/trace.mjs";
import { bench } from "../evals/harness-bench/lib/build.mjs";
import { startTarget } from "../evals/harness-bench/lib/target.mjs";
import { openNative } from "../evals/harness-bench/lib/runner-native.mjs";

test("locked CLI RPC completes an offline stage and archives the actual session", { timeout: 90000 }, async t => {
	const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pi-rpc-")));
	t.after(() => rmSync(tmp, { recursive: true, force: true }));
	const cwd = join(tmp, "repo"), artifactDir = join(tmp, "out");
	mkdirSync(artifactDir);
	const taskId = "t1-quick-fix";
	prepareTaskWorkspace(taskPaths(bench, taskId).repoDir, cwd);
	const docker = process.argv.includes("--docker");
	const trace = new TraceRecorder(join(artifactDir, "trace.jsonl"));
	const relay = await startEvalRelay({ socketPath: docker ? join(tmp, "relay.sock") : undefined,
		arm: "N", dryRunHandler: createDryRunHandler({ taskId, arm: "N" }) });
	try {
		const target = await startTarget({ docker, cwd, relay, arm: "N", model: "fixture", thinkingLevel: "high" });
		try {
			const runner = await openNative({ target, relay, trace });
			try {
				const result = await runner.stage({ prompt: "Fix the parser", trace });
				assert.equal(result.end, "done");
				assert.equal(result.interactions, 0);
				assert.ok(trace.events.some(e => e.type === "agent_settled"));
				assert.ok(trace.events.some(e => e.type === "turn_end"));
			} finally { await runner.close(artifactDir); }
			assert.ok(existsSync(join(artifactDir, "session.jsonl")));
		} finally { await target.close(); }
	} finally { await relay.close(); }
});
