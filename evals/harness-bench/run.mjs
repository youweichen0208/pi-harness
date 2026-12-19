#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createDryRunHandler } from "./lib/dry-run-model.mjs";
import { auditArm, renderAuditMarkdown } from "./lib/monitor-audit.mjs";
import { startEvalRelay } from "./lib/relay.mjs";
import { renderHtmlReport, renderMarkdownReport } from "./lib/report.mjs";
import { runHarnessArm } from "./lib/runner-harness.mjs";
import { runNativeArm } from "./lib/runner-native.mjs";
import { reanalyzeSummary, summarizeRun, TraceRecorder } from "./lib/trace.mjs";
import { cleanupExtraWorktrees, collectHygiene, prepareTaskWorkspace, taskPaths } from "./lib/workspace.mjs";

const BENCH_ROOT = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(BENCH_ROOT, "..", "..");

function parseArgs(argv) {
	const opts = {
		mode: "dry-run",
		models: [],
		thinkingLevel: "medium",
		maxRequests: 80,
		timeoutSec: 600,
		minIntervalMs: 0,
		tasks: ["t1-quick-fix", "t2-task-hub"],
		arms: ["native-pi", "pi-harness"],
		planTrigger: "natural",
		lightModel: undefined,
		anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL,
		anthropicAuthEnv: "ANTHROPIC_AUTH_TOKEN",
		authStyle: "bearer",
		outDir: undefined,
		reanalyzeDir: undefined,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw Error(`Missing value for ${a}`);
			return argv[++i];
		};
		if (a === "--dry-run") opts.mode = "dry-run";
		else if (a === "--live") opts.mode = "live";
		else if (a === "--reanalyze") { opts.mode = "reanalyze"; opts.reanalyzeDir = resolve(next()); }
		else if (a === "--model" || a === "--models") opts.models.push(...next().split(",").map(s => s.trim()).filter(Boolean));
		else if (a === "--thinking") opts.thinkingLevel = next();
		else if (a === "--max-requests") opts.maxRequests = Number(next());
		else if (a === "--timeout-sec") opts.timeoutSec = Number(next());
		else if (a === "--min-interval-ms") opts.minIntervalMs = Number(next());
		else if (a === "--tasks") opts.tasks = next().split(",").map(s => s.trim()).filter(Boolean);
		else if (a === "--arms") opts.arms = next().split(",").map(s => s.trim()).filter(Boolean);
		else if (a === "--plan-trigger") opts.planTrigger = next();
		else if (a === "--light-model") opts.lightModel = next();
		else if (a === "--anthropic-base-url") opts.anthropicBaseUrl = next();
		else if (a === "--anthropic-auth-env") opts.anthropicAuthEnv = next();
		else if (a === "--auth-style") opts.authStyle = next();
		else if (a === "--out") opts.outDir = resolve(next());
		else if (a === "--help" || a === "-h") {
			console.log([
				"Usage: node evals/harness-bench/run.mjs [--dry-run | --live --model <id>]",
				"  --dry-run                    Run offline scripted fixture across all arms & tasks",
				"  --live                       Run real models via budget-guarded relay",
				"  --models <csv>               Model ID(s) or provider/id specs",
				"  --thinking <level>           off|minimal|low|medium|high|xhigh|max (default: medium)",
				"  --max-requests <N>           Max upstream HTTP requests per arm (default: 80)",
				"  --timeout-sec <N>            Wall timeout per arm in seconds (default: 600)",
				"  --tasks <csv>                t1-quick-fix,t2-task-hub,t3-ledger",
				"  --arms <csv>                 native-pi,pi-harness",
				"  --plan-trigger <mode>        natural|slash (default: natural)",
				"  --light-model <id>           Optional scout.md lightweight role model for pi-harness",
				"  --anthropic-base-url <url>   Direct Anthropic-compatible gateway base URL",
				"  --anthropic-auth-env <ENV>   Env var holding gateway token (default: ANTHROPIC_AUTH_TOKEN)",
				"  --auth-style <bearer|x-api-key> Upstream auth header style (default: bearer)",
				"  --reanalyze <runDir>         Recompute summaries & reports offline from archived traces",
				"  --out <dir>                  Output directory (default: .scratch/extension-benchmark/runs/<ts>)",
			].join("\n"));
			process.exit(0);
		} else {
			throw Error(`Unknown argument: ${a}`);
		}
	}
	if (opts.mode === "dry-run" && !opts.models.length) opts.models = ["dry-run-model"];
	if (opts.mode === "live" && !opts.models.length) throw Error("--live requires --model / --models");
	return opts;
}

function sanitizeSlug(value) {
	return value.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
}

function gitHeadSha() {
	try { return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim(); }
	catch { return "unknown"; }
}

async function resolveLiveModelSetup(modelSpec, opts, sharedRuntimeRef) {
	// Path 1: Explicit Anthropic-compatible gateway via ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN
	if (opts.anthropicBaseUrl) {
		const token = process.env[opts.anthropicAuthEnv];
		if (!token) throw Error(`Missing gateway auth token in env var ${opts.anthropicAuthEnv}`);
		return {
			api: "anthropic-messages",
			upstreamUrl: opts.anthropicBaseUrl,
			authStyle: opts.authStyle,
			entry: {
				id: modelSpec,
				name: modelSpec,
				reasoning: true,
				input: ["text", "image"],
				contextWindow: 262144,
				maxTokens: 32768,
			},
			getUpstreamAuth: async () => ({ apiKey: token, baseUrl: opts.anthropicBaseUrl }),
		};
	}

	// Path 2: User's ~/.pi/agent/ via official ModelRuntime (supports API keys & OAuth)
	if (!sharedRuntimeRef.current) {
		const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
		sharedRuntimeRef.current = await ModelRuntime.create({
			authPath: join(agentDir, "auth.json"),
			modelsPath: join(agentDir, "models.json"),
			allowModelNetwork: false,
		});
	}
	const runtime = sharedRuntimeRef.current;
	const slash = modelSpec.indexOf("/");
	if (slash <= 0) throw Error(`Without --anthropic-base-url, --model must be provider/modelId (got "${modelSpec}")`);
	const provider = modelSpec.slice(0, slash), id = modelSpec.slice(slash + 1);
	const model = runtime.getModel(provider, id);
	if (!model) throw Error(`Model "${modelSpec}" not found in Pi ModelRuntime`);
	return {
		api: model.api,
		upstreamUrl: model.baseUrl,
		authStyle: model.api === "anthropic-messages" ? "x-api-key" : "bearer",
		entry: {
			id: model.id,
			name: model.name || model.id,
			reasoning: !!model.reasoning,
			input: model.input ?? ["text"],
			contextWindow: model.contextWindow ?? 131072,
			maxTokens: model.maxTokens ?? 16384,
		},
		getUpstreamAuth: async (_m, signal) => {
			const res = await runtime.getAuth(model, { signal });
			if (!res?.auth) throw Error(`No credentials available for ${modelSpec}`);
			return { apiKey: res.auth.apiKey, headers: res.auth.headers, baseUrl: res.auth.baseUrl || model.baseUrl };
		},
	};
}

function runReanalyze(reanalyzeDir, outDir) {
	const manifestPath = join(reanalyzeDir, "manifest.json");
	const summariesPath = join(reanalyzeDir, "summaries.json");
	if (!existsSync(manifestPath) || !existsSync(summariesPath)) {
		throw Error(`Missing manifest.json or summaries.json in ${reanalyzeDir}`);
	}
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	const previousSummaries = JSON.parse(readFileSync(summariesPath, "utf8"));
	const targetDir = outDir ?? reanalyzeDir;
	mkdirSync(targetDir, { recursive: true });
	if (targetDir !== reanalyzeDir) {
		writeFileSync(join(targetDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
	}
	const summaries = [];
	const tracesByKey = new Map();
	for (const prev of previousSummaries) {
		const tracePath = join(reanalyzeDir, sanitizeSlug(prev.model), prev.taskId, prev.arm, "trace.jsonl");
		const events = existsSync(tracePath)
			? readFileSync(tracePath, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
			: [];
		const updated = reanalyzeSummary(prev, events);
		summaries.push(updated);
		tracesByKey.set(`${updated.model}::${updated.taskId}::${updated.arm}`, events);
		const armOut = join(targetDir, sanitizeSlug(updated.model), updated.taskId, updated.arm);
		mkdirSync(armOut, { recursive: true });
		writeFileSync(join(armOut, "summary.json"), JSON.stringify(updated, null, 2), "utf8");
		const steady = typeof updated.tokens.steadyCacheHitRate === "number" ? ` / steady ${(updated.tokens.steadyCacheHitRate * 100).toFixed(1)}%` : "";
		const mark = updated.tokens.usageSemantics === "inclusive-input" ? "†" : "";
		console.log(
			`  ↻ ${updated.model} | ${updated.taskId} | ${updated.arm} | tokens=${updated.tokens.total}${mark}`
			+ ` | cache=${(updated.tokens.cacheHitRate * 100).toFixed(1)}%${mark}${steady}`
			+ ` | busts=${updated.tokens.cacheBustCount}`,
		);
	}
	writeFileSync(join(targetDir, "summaries.json"), JSON.stringify(summaries, null, 2), "utf8");
	writeFileSync(join(targetDir, "report.md"), renderMarkdownReport({ manifest, summaries }), "utf8");
	writeFileSync(join(targetDir, "report.html"), renderHtmlReport({ manifest, summaries, tracesByKey }), "utf8");
	console.log(`\nReanalyzed report written to:\n  ${join(targetDir, "report.md")}\n  ${join(targetDir, "report.html")}`);
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.mode === "reanalyze") {
		runReanalyze(opts.reanalyzeDir, opts.outDir);
		return;
	}
	const runId = new Date().toISOString().replace(/[:.]/g, "-");
	const outDir = opts.outDir ?? join(REPO_ROOT, ".scratch", "extension-benchmark", "runs", runId);
	mkdirSync(outDir, { recursive: true });

	const manifest = {
		runId,
		mode: opts.mode,
		models: opts.models,
		thinkingLevel: opts.thinkingLevel,
		maxRequests: opts.maxRequests,
		timeoutSec: opts.timeoutSec,
		tasks: opts.tasks,
		arms: opts.arms,
		planTrigger: opts.planTrigger,
		lightModel: opts.lightModel ?? null,
		gitHead: gitHeadSha(),
		startedAt: new Date().toISOString(),
	};
	writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

	const sharedRuntimeRef = { current: undefined };
	const summaries = [];
	const tracesByKey = new Map();
	const audits = [];

	try {
		for (const modelSpec of opts.models) {
			const modelConfig = opts.mode === "dry-run"
				? {
					api: "anthropic-messages",
					upstreamUrl: undefined,
					authStyle: "bearer",
					entry: { id: modelSpec, name: modelSpec, reasoning: true, input: ["text", "image"], contextWindow: 131072, maxTokens: 16384 },
				}
				: await resolveLiveModelSetup(modelSpec, opts, sharedRuntimeRef);

			const lightEntry = opts.lightModel ? {
				id: opts.lightModel,
				name: opts.lightModel,
				reasoning: true,
				input: ["text"],
				contextWindow: 131072,
				maxTokens: 16384,
			} : undefined;

			for (const taskId of opts.tasks) {
				const paths = taskPaths(BENCH_ROOT, taskId);
				const promptText = readFileSync(paths.promptFile, "utf8").trim();
				const userPolicy = JSON.parse(readFileSync(paths.policyFile, "utf8"));
				const { verify } = await import(pathToFileURL(paths.verifyFile).href);

				for (const arm of opts.arms) {
					const label = `${modelSpec} | ${taskId} | ${arm}`;
					console.log(`\n▶ Running ${label} ...`);
					const artifactDir = join(outDir, sanitizeSlug(modelSpec), taskId, arm);
					mkdirSync(artifactDir, { recursive: true });
					const trace = new TraceRecorder(join(artifactDir, "trace.jsonl"));

					const workTemp = await realpath(await mkdtemp(join(tmpdir(), `pi-bench-work-${taskId}-`)));
					const repoDir = join(workTemp, "repo");
					const { baseHead } = prepareTaskWorkspace(paths.repoDir, repoDir);

					const relay = await startEvalRelay({
						mode: opts.mode,
						upstreamUrl: modelConfig.upstreamUrl,
						authStyle: modelConfig.authStyle,
						getUpstreamAuth: modelConfig.getUpstreamAuth,
						allowedModels: [modelConfig.entry.id, ...(lightEntry ? [lightEntry.id] : [])],
						maxRequests: opts.maxRequests,
						timeoutMs: opts.timeoutSec * 1000,
						minIntervalMs: opts.minIntervalMs,
						stopOnRefusal: true,
						arm,
						dryRunHandler: opts.mode === "dry-run" ? createDryRunHandler({ taskId, arm }) : undefined,
						onRecord: rec => trace.record("llm_response", rec),
					});

					let runOutcome, verifyResult, hygiene;
					try {
						if (arm === "native-pi") {
							runOutcome = await runNativeArm({
								cwd: repoDir,
								promptText,
								relay,
								modelConfig,
								thinkingLevel: opts.thinkingLevel,
								timeoutMs: opts.timeoutSec * 1000,
								trace,
								artifactDir,
							});
						} else if (arm === "pi-harness") {
							runOutcome = await runHarnessArm({
								cwd: repoDir,
								promptText,
								userPolicy,
								planTrigger: taskId === "t1-quick-fix" ? "natural" : opts.planTrigger,
								relay,
								modelConfig,
								lightModelEntry: lightEntry,
								thinkingLevel: opts.thinkingLevel,
								timeoutMs: opts.timeoutSec * 1000,
								trace,
								artifactDir,
							});
						} else {
							throw Error(`Unknown arm: ${arm}`);
						}

						hygiene = collectHygiene(repoDir, baseHead);
						writeFileSync(join(artifactDir, "git.diff"), hygiene.diff, "utf8");
						writeFileSync(join(artifactDir, "hygiene.json"), JSON.stringify({ ...hygiene, diff: undefined }, null, 2), "utf8");

						verifyResult = await verify(repoDir);
						writeFileSync(join(artifactDir, "verify.json"), JSON.stringify(verifyResult, null, 2), "utf8");
						trace.record("verify_result", { passed: verifyResult.passed, total: verifyResult.total, ok: verifyResult.ok });
					} finally {
						await relay.close();
						cleanupExtraWorktrees(repoDir);
						await rm(workTemp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
					}

					const summary = summarizeRun({
						taskId,
						arm,
						modelLabel: modelSpec,
						wallMs: runOutcome.wallMs,
						events: trace.events,
						relayRecords: relay.records,
						relayRejected: relay.rejected,
						relayExhausted: relay.exhausted,
						verifyResult,
						hygiene,
						planText: runOutcome.planText,
						subagents: runOutcome.subagents,
						jobs: runOutcome.jobs,
						error: runOutcome.error,
					});
					writeFileSync(join(artifactDir, "summary.json"), JSON.stringify(summary, null, 2), "utf8");
					summaries.push(summary);
					if (arm === "pi-harness") {
						const audit = auditArm(artifactDir);
						writeFileSync(join(artifactDir, "monitor-audit.json"), JSON.stringify(audit, null, 2), "utf8");
						audits.push(renderAuditMarkdown(label, audit));
						writeFileSync(join(outDir, "monitor-audit.md"), `# Request Monitor vs relay audit\n\n${audits.join("\n")}`, "utf8");
						console.log(`  ↳ monitor coverage ${audit.matching.coveragePct}% | missed=${audit.matching.missedByMonitor.length} phantom=${audit.matching.phantomInMonitor.length} usageΔ=${audit.accuracy.usageMismatch.length}`);
					}
					tracesByKey.set(`${modelSpec}::${taskId}::${arm}`, trace.events);

					// Write incremental reports after every arm so progress is always inspectable
					writeFileSync(join(outDir, "summaries.json"), JSON.stringify(summaries, null, 2), "utf8");
					writeFileSync(join(outDir, "report.md"), renderMarkdownReport({ manifest, summaries }), "utf8");
					writeFileSync(join(outDir, "report.html"), renderHtmlReport({ manifest, summaries, tracesByKey }), "utf8");

					const steadyStr = typeof summary.tokens.steadyCacheHitRate === "number" ? `/steady ${(summary.tokens.steadyCacheHitRate * 100).toFixed(0)}%` : "";
					const bustStr = summary.tokens.cacheBustCount > 0 ? ` | ⚠️busts=${summary.tokens.cacheBustCount}` : "";
					console.log(
						`  ${summary.outcome.ok ? "✓" : "✗"} ${label} | verify=${summary.outcome.passed}/${summary.outcome.total}`
						+ ` | wall=${(summary.timing.wallMs / 1000).toFixed(1)}s | reqs=${summary.requests.total}`
						+ ` | tokens=${summary.tokens.total} (cache ${(summary.tokens.cacheHitRate * 100).toFixed(0)}%${steadyStr})`
						+ bustStr
						+ (summary.error ? ` | err=${summary.error.slice(0, 120)}` : ""),
					);
				}
			}
		}
	} finally {
		await sharedRuntimeRef.current?.settleCredentialWrites().catch(() => {});
	}

	console.log(`\nReport written to:\n  ${join(outDir, "report.md")}\n  ${join(outDir, "report.html")}`);
	if (opts.mode === "dry-run" && summaries.some(s => !s.outcome.ok)) {
		process.exitCode = 1;
	}
}

await main();
