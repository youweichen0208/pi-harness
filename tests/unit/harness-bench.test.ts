import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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
