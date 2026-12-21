import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";

const BENCH_ROOT = resolve("evals/harness-bench");
const loadEvalMod = (rel: string) => import(pathToFileURL(join(BENCH_ROOT, rel)).href);
const temps: string[] = [];
afterEach(() => {
	for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string) {
	const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
	temps.push(dir);
	return dir;
}

it("baseline t1-quick-fix passes existing repo tests but fails hidden bug verifications", async () => {
	const { prepareTaskWorkspace, taskPaths } = await loadEvalMod("lib/workspace.mjs");
	const paths = taskPaths(BENCH_ROOT, "t1-quick-fix");
	const repoDir = join(tempDir("pi-bench-t1-"), "repo");
	prepareTaskWorkspace(paths.repoDir, repoDir);
	const { verify } = await import(pathToFileURL(paths.verifyFile).href);
	const result = await verify(repoDir);
	expect(result.ok).toBe(false);
	expect(result.checks.find((c: { name: string }) => c.name === "repo_tests_pass")?.ok).toBe(true);
	expect(result.passed).toBeLessThan(result.total);
});

it("baseline t2-task-hub passes existing unit tests but fails hidden feature verifications", async () => {
	const { prepareTaskWorkspace, taskPaths } = await loadEvalMod("lib/workspace.mjs");
	const paths = taskPaths(BENCH_ROOT, "t2-task-hub");
	const repoDir = join(tempDir("pi-bench-t2-"), "repo");
	prepareTaskWorkspace(paths.repoDir, repoDir);
	const { verify } = await import(pathToFileURL(paths.verifyFile).href);
	const result = await verify(repoDir);
	expect(result.ok).toBe(false);
	expect(result.checks.find((c: { name: string }) => c.name === "repo_tests_pass")?.ok).toBe(true);
	expect(result.passed).toBeLessThan(result.total);
}, 20_000);

it("aggregates trace metrics, flags t1 overtriggering, and renders markdown + html reports", async () => {
	const { summarizeRun } = await loadEvalMod("lib/trace.mjs");
	const { renderHtmlReport, renderMarkdownReport } = await loadEvalMod("lib/report.mjs");
	const summaryA = summarizeRun({
		taskId: "t1-quick-fix",
		arm: "native-pi",
		modelLabel: "test-model",
		wallMs: 2000,
		events: [{ type: "tool_end", toolName: "read", isError: false }, { type: "tool_end", toolName: "edit", isError: false }],
		relayRecords: [{ seq: 1, durationMs: 800, ttftMs: 200, status: 200, actorHint: "parent-normal", toolCount: 4, toolSchemaChars: 2700, usage: { input: 500, output: 100, cacheRead: 500, cacheWrite: 0 } }],
		verifyResult: { passed: 8, total: 8, ok: true, checks: [] },
		hygiene: { dirtyFileCount: 1, extraWorktreeCount: 0, lingeringSubagentBranches: 0, commitsSinceBase: 0 },
	});
	const summaryB = summarizeRun({
		taskId: "t1-quick-fix",
		arm: "pi-harness",
		modelLabel: "test-model",
		wallMs: 4000,
		events: [
			{ type: "plan_proposal", decision: "decline" },
			{ type: "tool_end", toolName: "request_plan_mode", isError: false },
			{ type: "tool_end", toolName: "task", isError: false },
		],
		relayRecords: [{ seq: 1, durationMs: 1200, ttftMs: 300, status: 200, actorHint: "parent-normal", toolCount: 13, toolSchemaChars: 7400, usage: { input: 1000, output: 150, cacheRead: 1000, cacheWrite: 0 } }],
		verifyResult: { passed: 8, total: 8, ok: true, checks: [] },
		hygiene: { dirtyFileCount: 1, extraWorktreeCount: 0, lingeringSubagentBranches: 0, commitsSinceBase: 0 },
	});
	expect(summaryA.tokens.cacheHitRate).toBe(0.5);
	expect(summaryB.harnessTax.overtriggerFlags).toEqual(["proposed_plan(1)", "subagent_task(1)"]);

	const manifest = { runId: "r1", mode: "dry-run", thinkingLevel: "medium", planTrigger: "natural", gitHead: "abc", startedAt: "2026-01-01", models: ["test-model"] };
	const md = renderMarkdownReport({ manifest, summaries: [summaryA, summaryB] });
	expect(md).toContain("A/B 增量对照");
	expect(md).toContain("2.00x");
	expect(md).toContain("proposed_plan(1)");

	const html = renderHtmlReport({ manifest, summaries: [summaryA, summaryB], tracesByKey: new Map() });
	expect(html).toContain("<!doctype html>");
	expect(html).toContain("test-model");
});

it("normalizes OpenAI prompt_tokens and Anthropic inclusive-input proxy usage without double counting", async () => {
	const { createUsageTap } = await loadEvalMod("lib/relay.mjs");
	const { detectUsageSemantics, reanalyzeSummary, summarizeRun } = await loadEvalMod("lib/trace.mjs");
	const { renderMarkdownReport } = await loadEvalMod("lib/report.mjs");

	// OpenAI Chat Completions: prompt_tokens includes cached_tokens -> subtract to exclusive uncached input
	const oaiChat = createUsageTap();
	oaiChat.push(Buffer.from('data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":4000,"completion_tokens":200,"prompt_tokens_details":{"cached_tokens":3200}}}\n\n'));
	const chatRes = oaiChat.finish();
	expect(chatRes.usageSource).toBe("openai");
	expect(chatRes.usage).toEqual({ input: 800, output: 200, cacheRead: 3200, cacheWrite: 0 });

	// OpenAI Responses API: input_tokens includes input_tokens_details.cached_tokens
	const oaiResp = createUsageTap();
	oaiResp.push(Buffer.from('data: {"response":{"usage":{"input_tokens":5000,"output_tokens":300,"input_tokens_details":{"cached_tokens":4500}}}}\n\n'));
	const respRes = oaiResp.finish();
	expect(respRes.usageSource).toBe("openai");
	expect(respRes.usage).toEqual({ input: 500, output: 300, cacheRead: 4500, cacheWrite: 0 });

	// Anthropic-compatible gateway wrapping Moonshot/Kimi (256-token blocks, input_tokens includes cacheRead + cacheWrite)
	const kimiRecords = [
		{ seq: 1, status: 200, durationMs: 1000, actorHint: "parent-normal", toolCount: 4, toolSchemaChars: 2800, messageCount: 1, usageSource: "anthropic", usage: { input: 1513, output: 183, cacheRead: 0, cacheWrite: 1280 } },
		{ seq: 2, status: 200, durationMs: 1000, actorHint: "parent-normal", toolCount: 4, toolSchemaChars: 2800, messageCount: 3, usageSource: "anthropic", usage: { input: 1954, output: 173, cacheRead: 1280, cacheWrite: 512 } },
		{ seq: 3, status: 200, durationMs: 1000, actorHint: "parent-normal", toolCount: 4, toolSchemaChars: 2800, messageCount: 5, usageSource: "anthropic", usage: { input: 2916, output: 934, cacheRead: 1792, cacheWrite: 1024 } },
		{ seq: 4, status: 200, durationMs: 1000, actorHint: "parent-normal", toolCount: 4, toolSchemaChars: 2800, messageCount: 7, usageSource: "anthropic", usage: { input: 5027, output: 239, cacheRead: 4608, cacheWrite: 256 } },
	];
	expect(detectUsageSemantics(kimiRecords)).toBe("inclusive-input");

	const summary = summarizeRun({
		taskId: "t1-quick-fix",
		arm: "native-pi",
		modelLabel: "moonshot/kimi-k3.1-pro",
		wallMs: 4000,
		relayRecords: kimiRecords,
		verifyResult: { passed: 8, total: 8, ok: true, checks: [] },
	});
	// True prompt tokens = 1513 + 1954 + 2916 + 5027 = 11410; cacheRead = 7680 -> hit = 67.31% (steady = 7680 / 9897 = 77.60%)
	expect(summary.tokens.usageSemantics).toBe("inclusive-input");
	expect(summary.tokens.total).toBe(11410 + 183 + 173 + 934 + 239);
	expect(summary.tokens.cacheHitRate).toBeCloseTo(7680 / 11410, 3);
	expect(summary.tokens.steadyCacheHitRate).toBeCloseTo(7680 / 9897, 3);
	expect(summary.tokens.cacheBustCount).toBe(0);

	// Reanalyze preserves outcome/hygiene while recomputing normalized metrics from trace events
	const traceEvents = kimiRecords.map(r => ({ type: "llm_response", ...r }));
	const reanalyzed = reanalyzeSummary({ ...summary, tokens: { ...summary.tokens, cacheHitRate: 0.33 } }, traceEvents);
	expect(reanalyzed.tokens.cacheHitRate).toBeCloseTo(7680 / 11410, 3);
	expect(reanalyzed.outcome.passed).toBe(8);

	const md = renderMarkdownReport({
		manifest: { runId: "r2", mode: "live", thinkingLevel: "medium", planTrigger: "natural", gitHead: "abc", startedAt: "2026-01-01", models: ["moonshot/kimi-k3.1-pro"] },
		summaries: [summary],
	});
	expect(md).toContain("†");
	expect(md).toContain("inclusive-input-normalized");
});

it("distinguishes short-task cold starts (0 busts) from real mid-stream cache busts and separates parent/subagent rates", async () => {
	const { summarizeRun } = await loadEvalMod("lib/trace.mjs");
	const { renderHtmlReport, renderMarkdownReport } = await loadEvalMod("lib/report.mjs");

	// Healthy 4-turn short run + 2-turn subagent: 0 busts
	const healthy = summarizeRun({
		taskId: "t2-task-hub",
		arm: "pi-harness",
		modelLabel: "qwen4-max",
		wallMs: 10_000,
		relayRecords: [
			{ seq: 1, status: 200, durationMs: 500, actorHint: "parent-normal", toolCount: 13, toolSchemaChars: 7900, messageCount: 1, usage: { input: 6, output: 100, cacheRead: 0, cacheWrite: 5000 } },
			{ seq: 2, status: 200, durationMs: 500, actorHint: "parent-normal", toolCount: 13, toolSchemaChars: 7900, messageCount: 3, usage: { input: 7, output: 100, cacheRead: 5000, cacheWrite: 500 } },
			{ seq: 3, status: 200, durationMs: 500, actorHint: "subagent", toolCount: 4, toolSchemaChars: 2800, messageCount: 1, usage: { input: 6, output: 100, cacheRead: 0, cacheWrite: 2000 } },
			{ seq: 4, status: 200, durationMs: 500, actorHint: "subagent", toolCount: 4, toolSchemaChars: 2800, messageCount: 3, usage: { input: 7, output: 100, cacheRead: 2000, cacheWrite: 500 } },
			{ seq: 5, status: 200, durationMs: 500, actorHint: "parent-normal", toolCount: 13, toolSchemaChars: 7900, messageCount: 5, usage: { input: 7, output: 100, cacheRead: 5500, cacheWrite: 500 } },
		],
		verifyResult: { passed: 11, total: 11, ok: true, checks: [] },
	});
	expect(healthy.tokens.cacheBustCount).toBe(0);
	expect(healthy.tokens.parentCacheHitRate).toBeCloseTo(10500 / 16520, 3);
	expect(healthy.tokens.subagentCacheHitRate).toBeCloseTo(2000 / 4513, 3);
	expect(healthy.tokens.steadyCacheHitRate).toBeGreaterThan(0.85);

	// Broken cache run (simulating tail ephemeral injection busting prefix from 10000 -> 7961 -> 3223)
	const busted = summarizeRun({
		taskId: "t2-task-hub",
		arm: "pi-harness",
		modelLabel: "qwen4-max",
		wallMs: 12_000,
		relayRecords: [
			{ seq: 1, status: 200, durationMs: 500, actorHint: "parent-normal", toolCount: 14, toolSchemaChars: 8100, messageCount: 1, usage: { input: 6, output: 100, cacheRead: 0, cacheWrite: 7961 } },
			{ seq: 2, status: 200, durationMs: 500, actorHint: "parent-normal", toolCount: 14, toolSchemaChars: 8100, messageCount: 3, usage: { input: 6, output: 100, cacheRead: 7961, cacheWrite: 2194 } },
			{ seq: 3, status: 200, durationMs: 500, actorHint: "parent-normal", toolCount: 14, toolSchemaChars: 8100, messageCount: 5, usage: { input: 6, output: 100, cacheRead: 7961, cacheWrite: 5635 } },
			{ seq: 4, status: 200, durationMs: 500, actorHint: "parent-normal", toolCount: 14, toolSchemaChars: 8100, messageCount: 7, usage: { input: 6, output: 100, cacheRead: 3223, cacheWrite: 22093 } },
		],
		verifyResult: { passed: 11, total: 11, ok: true, checks: [] },
	});
	expect(busted.tokens.cacheBustCount).toBe(2);
	expect(busted.tokens.cacheBusts[0]).toMatchObject({ seq: 3, prevCached: 10155, actualRead: 7961 });
	expect(busted.tokens.cacheBusts[1]).toMatchObject({ seq: 4, prevCached: 13596, actualRead: 3223 });

	const manifest = { runId: "r3", mode: "live", thinkingLevel: "medium", planTrigger: "natural", gitHead: "abc", startedAt: "2026-01-01", models: ["qwen4-max"] };
	const md = renderMarkdownReport({ manifest, summaries: [busted] });
	expect(md).toContain("⚠️busts:2");
	expect(md).toContain("Cache Busts (2)");
	const html = renderHtmlReport({ manifest, summaries: [busted], tracesByKey: new Map() });
	expect(html).toContain("⚠️ 2 busts");
});

it("retains the actual response model across split SSE frames and plain JSON", async () => {
	const { createUsageTap } = await loadEvalMod("lib/relay.mjs");
	const tap = createUsageTap();
	for (const part of ['data: {"type":"message_start","message":{"mo', 'del":"canonical-v1","usage":{"input_tokens":10}}}\r\n\r\n', 'data: {"type":"message_delta","usage":{"output_tokens":8}}']) {
		tap.push(Buffer.from(part));
	}
	expect(tap.finish()).toMatchObject({ responseModel: "canonical-v1", usage: { input: 10, output: 8 } });
	const json = createUsageTap();
	json.push(Buffer.from('{"model":"other","usage":{"output_tokens":4}}'));
	expect(json.finish().responseModel).toBe("other");
});

it("both offline runners start ledger work on money.js and reject unknown tasks", async () => {
	const { createDryRunHandler } = await loadEvalMod("lib/dry-run-model.mjs");
	for (const arm of ["native-pi", "pi-harness"]) {
		const handle = createDryRunHandler({ arm, taskId: "t3-ledger" });
		const frames: string[] = [];
		await handle({ messages: [] }, { writeHead() {}, write(s: string) { frames.push(s); }, end() {} }, { meta: {} });
		expect(frames.join("")).toContain("src/money.js");
		expect(frames.join("")).not.toContain("src/protocol.js");
		expect(() => createDryRunHandler({ arm, taskId: "missing" })).toThrow(/unknown/i);
	}
});

it("restores an unstaged binary and new text files without changing the working index", async () => {
	const { prepareTaskWorkspace, taskPaths, collectHygiene, runGit } = await loadEvalMod("lib/workspace.mjs");
	const source = taskPaths(BENCH_ROOT, "t1-quick-fix").repoDir;
	const root = tempDir("bench-binary-"), repo = join(root, "repo"), restored = join(root, "restored");
	const { baseHead } = prepareTaskWorkspace(source, repo);
	const binary = Buffer.from([0, 0, 255, 0, 128, 21]);
	writeFileSync(join(repo, "picture.bin"), binary);
	writeFileSync(join(repo, "new file.txt"), "test\n");
	const status = runGit(repo, ["status", "--porcelain"]);
	const { diff } = collectHygiene(repo, baseHead);
	expect(runGit(repo, ["status", "--porcelain"])).toEqual(status);
	expect(diff).toContain("GIT binary patch");
	const patch = join(root, "patch");
	writeFileSync(patch, diff);
	prepareTaskWorkspace(source, restored);
	runGit(restored, ["apply", patch]);
	expect(readFileSync(join(restored, "picture.bin"))).toEqual(binary);
	expect(readFileSync(join(restored, "new file.txt"), "utf8")).toBe("test\n");
});

it("a second recorder cannot truncate the archived run and a crash leaves valid events", async () => {
	const { TraceRecorder } = await loadEvalMod("lib/trace.mjs");
	const file = join(tempDir("bench-replay-"), "trace.jsonl");
	const first = new TraceRecorder(file);
	first.record("run_start");
	first.record("run_error", { message: "interrupted" });
	expect(() => new TraceRecorder(file)).toThrow();
	expect(first.events.map((e: { type: string }) => e.type)).toEqual(["run_start", "run_error"]);
});
