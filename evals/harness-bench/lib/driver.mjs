import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AgentClock } from "./budget.mjs";
import { taskSpec, prepareCase, readPrompt } from "./catalog.mjs";
import { scriptedTask } from "./interventions.mjs";
import { createDryRunHandler } from "./dry-run-model.mjs";
import { startTarget } from "./target.mjs";
import { startEvalRelay, digest } from "./relay.mjs";
import { openHarness } from "./runner-harness.mjs";
import { openNative } from "./runner-native.mjs";
import { freezeBaseline, restorePatch } from "./workspace.mjs";
import { TraceRecorder, readTrace, summarizeRun } from "./trace.mjs";
import { grade, benchmarkFor, workloadHash, qualityPass, replayInputs } from "./grading.mjs";
import { auditArchive, costOf } from "./audit.mjs";
import { inspectTarget, residual, clearResidual, saveJson, readJson, snapshots, fingerprint } from "./evidence.mjs";
import { executionBuild } from "./release-build.mjs";
import { resultId } from "./ledger.mjs";
import { stageMetrics } from "./behaviour.mjs";
import { normalizeUsage } from "../../../server/pi/usage-semantics.ts";

function offline(spec, a) {
	if (["K1", "K2", "K3"].includes(spec.task) && a.planTrigger !== "slash" && a.suite !== "P4") {
		return createDryRunHandler({ arm: a.arm, taskId: spec.dir.split("/").at(-1) });
	}
	return scriptedTask(spec, a);
}

export async function rescoreStage(out, patch = "changes.patch", { allowUpdatedVerifier = false, image, thresholds } = {}) {
	const meta = readJson(join(out, "manifest.json"));
	const spec = taskSpec(meta.task, meta.stage);
	const updated=!!(thresholds && allowUpdatedVerifier && benchmarkFor(meta.task));
	const scoring=replayInputs(spec,meta,{allowUpdatedVerifier,updated});
	const benchmarkTask=updated || meta.workloadHash ? benchmarkFor(meta.task) : undefined;
	const thresholdMs=updated?thresholds[meta.task+"-"+meta.stage]:meta.thresholdMs;
	if (updated && !thresholdMs) throw Error("Missing new performance calibration");
	const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pi-replay-")));
	try {
		const workspace = join(tmp, "submission");
		const trusted = join(dirname(out), "baseline");
		restorePatch(trusted, meta.baseHead, readFileSync(join(out, patch)), workspace);
		return await grade({ workspace, ...scoring, stage: meta.stage, seed: meta.seed,
			image: image ?? meta.scorerImage ?? meta.image, quota: meta.quota, thresholdMs, benchmarkTask });
	} finally { rmSync(tmp, { force: true, recursive: true }); }
}
const eligible = ["environment", "gateway", "drift"];
function classify({ error, result, audit, records, relay, hygiene, outcome }) {
	if (hygiene.oom || /Docker|environment|ENOENT|EACCES|ENOSPC|ECONNRESET|container exited/i.test(error ?? "")) return "environment";
	if (audit.drift.length) return "drift";
	if (relay.clock.expired || /Agent timeout/.test(error ?? "")) return "timeout";
	if (relay.exhausted || /budget exhausted/i.test(error ?? "")) return "budget";
	if (relay.refusal || records.length && records.at(-1).status >= 400 && records.at(-1).status !== 499) return "gateway";
	if (error || !audit.ok) return "harness";
	if (result?.end !== "done" || !outcome.ok || !hygiene.clean) return "model";
	return null;
}
function runIdentity(a) {
	return { experiment: a.experiment, task: a.task, arm: a.arm, label: a.label, model: a.model, repeat: a.repeat,
		wave: a.wave, suite: a.suite, topic: a.topic, seed: a.seed, track: a.track, level: a.level,
		planTrigger: a.planTrigger ?? "natural", approval: a.approval ?? "execute", childIsolation: a.childIsolation, intervention: a.intervention,
		attempt: a.attempt, position: a.position, blockId: a.block.id, row: a.row, generation: a.generation, startedAt: a.startedAt };
}
export async function runAttempt(a, options) {
	const { ledger, pool, mode, connection, prices, tokenLimits, mapping, thresholds, quota, signal } = options;
	const live = mode === "live";
	if (live && (!connection || !mapping?.[a.model])) throw Error("Missing live connection or observed model mapping");
	const requests = Math.min(a.requests, options.maxRequests ?? Infinity), limitMs = Math.min(a.ms, options.timeoutMs ?? Infinity);
	const first = taskSpec(a.task, a.stages[0]);
	const contextWindow = a.contextWindow ?? options.contextWindow ?? 262144;
	const settings = { contextWindow, reserveTokens: options.reserveTokens ?? 16384, keepRecentTokens: options.keepRecentTokens ?? 20000,
		thinkingLevel: "high", maxTokens: Math.min(32768, Math.floor(contextWindow / 2)) };
	const { image, scorerImage, provenance }=executionBuild(a,options,first.image);
	const pricing = prices?.[a.model];
	const temp = realpathSync(mkdtempSync(join(tmpdir(), "pi-case-")));
	const cwd = join(temp, "work"), trusted = join(a.dir, "baseline");
	let relay, target, runner, previous, trace, records, dir, tokens, overall, environmentError, stage, firstAt;
	const name = "pi-wave-" + randomUUID();
	const identity = runIdentity(a);
	const stats = { delivered: 0, requests: 0, drift: 0, gatewayErrors: 0, oom: false, audited: true, clean: true };
	const onAbort = () => relay?.pause();
	try {
		mkdirSync(a.dir, { recursive: true });
		saveJson(join(a.dir, "attempt.json"), { ...identity, name, image, temp, mode, settings }, { exclusive: true });
		const { baseHead, removed } = prepareCase(first, cwd);
		freezeBaseline(cwd, trusted);
		relay = await startEvalRelay({
			mode, ...(live && connection), pool, arm: a.arm, allowedModels: [a.model], maxRequests: requests,
			socketPath: join(temp, "r.sock"), timeoutMs: limitMs, stopOnRefusal: true, minIntervalMs: options.minIntervalMs ?? 0,
			onFirstRequest: first => saveJson(join(dir, "first-request.json"), first, { exclusive: true }),
			onDispatch: r => { ledger.dispatch(a, r); trace.record("dispatch", { requestId: r.requestId, at: r.upstreamAt }); },
			onRecord: r => {
				ledger.respond(r);
				trace.record("llm_response", r);
				records.push(r);
				if (r.usage) tokens += normalizeUsage(r.usage, pricing?.semantics ?? "standard").totalTokens;
			},
		});
		signal?.addEventListener("abort", onAbort, { once: true });
		for (stage of a.stages) {
			signal?.throwIfAborted();
			// H111-F intervenes on the first message of a run. Later C3
			// requirements continue in that conversation without another /plan.
			const current = stage === a.stages[0] ? a : { ...a, planTrigger: "natural", intervention: undefined };
			const stageIdentity = runIdentity(current);
			const spec = taskSpec(a.task, stage), prompt = readPrompt(spec, current.intervention);
			dir = join(a.dir, "s" + stage);
			trace = new TraceRecorder(join(dir, "trace.jsonl"));
			const thresholdMs = thresholds?.[a.task + "-" + stage];
			const meta = { ...stageIdentity, stage, id: resultId(a, stage), mode, settings, image, scorerImage, revision:spec.revision, quota, baseHead, removed,
				requests, limitMs, tokenLimit: tokenLimits?.[a.level], thresholdMs, verifierHash: fingerprint(spec.verifier),
				workloadHash: thresholdMs && benchmarkFor(a.task) ? workloadHash : undefined,
				pricing: pricing ?? null, mapping: mapping?.[a.model], promptHash: digest(prompt), ...provenance };
			saveJson(join(dir, "manifest.json"), meta, { exclusive: true });
			writeFileSync(join(dir, "prompt.md"), prompt);
			trace.record("run_start", stageIdentity);
			if (!target) {
				target = await startTarget({ docker: true, name, cwd, relay, arm: a.arm, model: a.model, image, quota, ...settings, childIsolation: a.childIsolation });
				runner = await (a.arm === "N" ? openNative : openHarness)({ target, relay, trace });
			}
			const before = await inspectTarget(target);
			const rejected = relay.rejected;
			let result, error;
			tokens = 0;
			records = [];
			const handler = live ? undefined : offline(spec, current);
			const clock = new AgentClock({ limitMs });
			firstAt ??= Date.now();
			relay.beginStage({ index: stage, limit: requests, clock, handler });
			const freezes = snapshots({ trusted, baseHead, cwd, dir, trace, clock, tokenLimit: meta.tokenLimit, tokens: () => tokens });
			const timer = setInterval(() => {
				if (clock.expired || signal?.aborted) relay.pause();
			}, 100);
			try {
				result = await runner.stage({ trace, prompt, artifactDir: dir, boundary: freezes.boundary, approval: a.approval, planTrigger: current.planTrigger });
			} catch (e) {
				error = e.message;
				trace.record("run_error", { message: error });
			} finally { clearInterval(timer); }
			const timing = clock.stop();
			relay.pause();
			const snapshot = freezes.freeze();
			for (let wait = 0; relay.pending && wait < 500; wait++) await delay(10);
			if (relay.pending) throw Error("Relay failed to drain");
			const after = await inspectTarget(target);
			const hygiene = residual(before, after, result?.jobs);
			saveJson(join(dir, "resources.json"), { before, after, hygiene });
			stats.oom ||= hygiene.oom;
			stats.clean &&= hygiene.clean;
			await runner.archive(dir);
			await runner.cancelJobs?.();
			if (!hygiene.clean && stage!==a.stages.at(-1)) {
				const cleaned=await clearResidual(target,before,after);
				saveJson(join(dir,"cleanup.json"),cleaned);
			}
			trace.record("run_end", { ...timing, end: result?.end, error, rss: process.memoryUsage().rss });
			const audit = auditArchive(dir, { arm: a.arm, previous, prompt, mapping: live ? mapping : { [a.model]: [a.model] } });
			saveJson(join(dir, "audit.json"), audit);
			for (const r of records) if (audit.actors[r.requestId]) r.actorHint = audit.actors[r.requestId];
			const cost = costOf(records, pricing);
			const release = await options.graders?.acquire(new AbortController().signal);
			let outcome;
			try { outcome = await rescoreStage(dir); }
			finally { release?.(); }
			saveJson(join(dir, "score.json"), outcome);
			const failure = classify({ error, result, audit, records, relay, hygiene, outcome });
			const events = trace.events;
			for (const event of events) if (event.type==="llm_response" && audit.actors[event.requestId]) event.actorHint=audit.actors[event.requestId];
			const summary = summarizeRun({ taskId: a.task, arm: a.arm, modelLabel: a.model, wallMs: timing.wallMs,
				events, relayRecords: records, relayRejected: relay.rejected - rejected, relayExhausted: relay.exhausted,
				verifyResult: outcome, hygiene, error, ...result });
			const row = { ...summary, ...stageIdentity, stage, end: result?.end, interactions: result?.interactions,
				timing: { ...summary.timing, ...timing, coldStartMs: stage === a.stages[0] ? firstAt - a.startedAt : 0 },
				hygiene, snapshots: snapshot, failure, outcome, strict: !failure, cost,activity:stageMetrics(events,cost.semantics,dir),
				audit: { ok: audit.ok, matched: audit.matched, total: audit.total, droppedCount: audit.droppedCount, drift: audit.drift.length, mainCoverage: audit.mainCoverage } };
			row.qualityPass = qualityPass(row);
			saveJson(join(dir, "summary.json"), row, { exclusive: true });
			ledger.stage(a, stage, join(a.relative, "s" + stage));
			stats.requests += records.length;
			stats.drift += audit.drift.length;
			stats.gatewayErrors += records.filter(r => r.status >= 400 && r.status !== 499).length;
			stats.audited &&= audit.ok;
			if (!failure) stats.delivered++;
			if (failure && (!overall || eligible.includes(failure))) overall = failure;
			previous = dir;
			options.onStage?.(row);
			if (eligible.includes(failure) || pool.exhausted || signal?.aborted) break;
		}
	} catch (error) {
		environmentError = String(error.message).slice(-800);
		overall = "environment";
		trace?.record("run_error", { message: environmentError });
		if (runner && dir) await runner.archive(dir).catch(() => {});
	} finally {
		signal?.removeEventListener("abort", onAbort);
		for (const resource of [runner, target, relay]) {
			try { await resource?.close(); } catch (e) { overall = "environment"; environmentError ??= e.message; }
		}
		rmSync(temp, { force: true, recursive: true, maxRetries: 5 });
	}
	// A valid stage can end exactly on the last global request. Remaining
	// stages never ran and must not be counted as a completed project.
	const partial = pool.exhausted && stage !== a.stages.at(-1) && !eligible.includes(overall);
	if (signal?.aborted) overall = "environment";
	else if (partial) overall = "budget";
	const status = signal?.aborted || partial ? "interrupted" : overall ? "failed" : "completed";
	const terminal = { status, failure: overall ?? null, ...stats, environmentError, endedAt: Date.now() };
	saveJson(join(a.dir, "result.json"), terminal);
	return terminal;
}
