import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { execFileSync } from "node:child_process";
import { fingerprint, readJson, saveJson } from "./evidence.mjs";
import { taskSpec, readPrompt } from "./catalog.mjs";
import { costOf } from "./audit.mjs";
import { auditArm } from "./monitor-audit.mjs";
import { readTrace, reanalyzeSummary } from "./trace.mjs";
import { rescoreStage } from "./driver.mjs";
import { benchmarkFor, functionalScore, scoreChecks, qualityPass, workloadHash } from "./grading.mjs";
import { stageMetrics } from "./behaviour.mjs";
import { digest } from "./relay.mjs";
import { seal, verifySeal } from "./provenance.mjs";
import { checkStageBuild } from "./release-build.mjs";
import { releaseSuites } from "./design.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";

export function safeArtifact(root, name) {
	if (isAbsolute(name)) throw Error("Absolute archive path");
	const real = realpathSync(root);
	const path = resolve(real,name);
	let parent=path;
	while (!existsSync(parent) && dirname(parent)!==parent) parent=dirname(parent);
	const rel = relative(real, resolve(realpathSync(parent),relative(parent,path)));
	if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) throw Error("Path outside archive");
	return path;
}
const retryable = new Set(["environment", "gateway", "drift"]);
const accepted = run => !run.reason && !retryable.has(run.failure) && ["completed","failed"].includes(run.status);
const total = (a, b) => a == null || b == null ? null : a + b;
const slug = name => name.replace(/[^a-zA-Z0-9._-]+/g,"_").slice(0,80);

function legacy(dir, manifest) {
	const rows = readJson(join(dir,"summaries.json")).map((row,i) => {
		const artifact = join(slug(row.model),row.taskId,row.arm);
		const trace = safeArtifact(dir,join(artifact,"trace.jsonl"));
		const summary = existsSync(trace) ? reanalyzeSummary(row,readTrace(trace)) : row;
		const checks = row.outcome.checks ?? [];
		const outcome = checks.length ? scoreChecks(checks) : { ...row.outcome, score: row.outcome.passed / (row.outcome.total || 1) };
		return { ...summary, outcome, task:row.taskId, label:row.arm, artifact, key:JSON.stringify([manifest.runId,i]),
			stage:1, repeat:1, attempt:1, mode:manifest.mode, suite:"legacy", wave:0, track:"legacy", legacy:true, valid:true,
			strict:!row.error && outcome.ok, cost:{ actual:null,normalized:null,tokens:summary.tokens }, audit:{ok:false,method:"legacy"} };
	});
	return { dir,manifest,rows,legacy:true,runs:[],charges:{ requests:rows.reduce((n,r)=>n+r.requests.total,0),actual:null,normalized:null } };
}
export function checkReceipts(records, events) {
	const pending = new Map(records.map(r=>[r.requestId,r]));
	if (pending.size !== records.length || records.length !== events.length) throw Error("Duplicate or missing ledger receipts");
	for (const e of events) {
		const record = pending.get(e.requestId);
		const keys=["model","responseModel","stage","status","usage","responseId","stopReason","usageSource","taskContext","coreToolsHash","toolSchemaBytes",
			"toolCacheBreaks","generationHash","tailHash","toolsHash","toolCount","toolNames","systemHash","maxTokens","ttftMs","durationMs","queueMs"];
		if (!record || !e.requestId || !keys.every(k=>isDeepStrictEqual(record[k],e[k]))) {
			throw Error("Trace and ledger receipt mismatch");
		}
		pending.delete(e.requestId);
	}
}
function update(row, path, records, semantics) {
	const events = readTrace(join(path,"trace.jsonl"));
	checkReceipts(records,events.filter(e=>e.type==="llm_response"));
	const audit = auditArm(path);
	for (const event of events) if (event.type === "llm_response" && audit.actors[event.requestId]) {
		event.actorHint = audit.actors[event.requestId];
	}
	const metrics = reanalyzeSummary(row,events);
	const { mainCoverage, total, matched, ok, droppedCount, mismatches, drift, issues, localAbort, streamErrors } = audit;
	return { ...row, requests:metrics.requests, tokens:metrics.tokens, harnessTax:metrics.harnessTax, extensions:metrics.extensions,
		rss:events.findLast(e=>e.type==="run_end")?.rss, summaries:audit.summaries,
		activity:stageMetrics(events,semantics,path),
		audit:{ mainCoverage,total,matched,ok,droppedCount,mismatches,drift:drift.length,issues,localAbort,streamErrors }, strict:row.strict && ok };
}

export function checkLocalStage(manifest,meta,block,run) {
	const variant=block.variants.find(v=>v.label===run.label);
	if (!variant || meta.label!==run.label || meta.arm!==variant.arm || meta.blockId!==block.id ||
		!block.stages.includes(meta.stage) || meta.mode!==manifest.mode ||
		["model","task","seed","track","topic","repeat","level","requests"].some(k=>meta[k]!==block[k])) {
		throw Error("Wrong local cell "+block.id);
	}
	checkStageBuild({...manifest,contextWindow:variant.contextWindow??manifest.contextWindow},meta);
	const task=taskSpec(block.task,meta.stage);
	const intervention=meta.stage===block.stages[0]?variant.intervention:undefined;
	const threshold=manifest.thresholds?.[block.task+"-"+meta.stage];
	if (meta.limitMs!==block.ms || meta.tokenLimit!==manifest.tokenLimits?.[block.level] ||
		!isDeepStrictEqual(meta.mapping,manifest.mapping?.[block.model]) || meta.thresholdMs!==threshold ||
		meta.verifierHash!==fingerprint(task.verifier) || meta.promptHash!==digest(readPrompt(task,intervention)) ||
		meta.workloadHash!==(threshold && benchmarkFor(block.task)?workloadHash:undefined)) {
		throw Error("Changed local prompt, scorer or budget "+block.id);
	}
}
/** Scan one case at a time. Never keep all traces or raw HTTP receipts in memory. */
export function loadExperiment(dir, { refresh = false, prices, comparison = false } = {}) {
	dir = realpathSync(dir);
	const manifest = readJson(join(dir,"manifest.json"));
	if (manifest.fingerprint) verifySeal(manifest);
	const dbPath = join(dir,"ledger.sqlite");
	if (!existsSync(dbPath)) return legacy(dir,manifest);
	const db = new DatabaseSync(dbPath,{readOnly:true});
	const rows = [], charges = { requests:0, excluded:0, unreceipted:0, unmeasured:0, actual:0, normalized:0, tokens:0 };
	try {
		db.exec("BEGIN");
		const blocks = db.prepare("SELECT * FROM blocks ORDER BY rowid").all();
		const specs = new Map(blocks.map(b => [b.blockId+"#"+b.generation,JSON.parse(b.spec)]));
		const runs = db.prepare("SELECT a.*,b.reason FROM attempts a JOIN blocks b USING(blockId,generation) ORDER BY a.id").all();
		const attempts = db.prepare("SELECT * FROM stages WHERE run=? ORDER BY stage");
		const receipts = db.prepare("SELECT stage,receipt FROM charges WHERE run=? ORDER BY rowid");
		for (const run of runs) {
			const spec = specs.get(run.blockId+"#"+run.generation);
			const stages = attempts.all(run.id);
			run.valid = accepted(run) && spec.stages.every(s=>stages.some(row=>row.stage===s));
			run.task = spec.task;
			run.model = spec.model;
			run.suite = spec.suite;
			run.topic = spec.topic;
			run.repeat = spec.repeat;
			run.stages = stages.length;
			run.detail = run.detail ? JSON.parse(run.detail) : {};
			run.requests = 0;
			const byStage = new Map();
			for (const c of receipts.iterate(run.id)) {
				run.requests++;
				charges.requests++;
				if (!run.valid) charges.excluded++;
				if (!c.receipt) { charges.unreceipted++; continue; }
				if (!byStage.has(c.stage)) byStage.set(c.stage,[]);
				const r = JSON.parse(c.receipt);
				if (!r.usage) charges.unmeasured++;
				byStage.get(c.stage).push(r);
			}
			const rates = (prices ?? manifest.prices)?.[spec.model];
			run.cost = costOf([...byStage.values()].flat(),rates);
			charges.tokens += run.cost.tokens.total;
			for (const metric of ["actual","normalized"]) charges[metric]=total(charges[metric],run.cost[metric]);
			for (const {stage,artifact} of stages) {
				const path = safeArtifact(dir,artifact);
				const meta = readJson(join(path,"manifest.json"));
				if(releaseSuites.includes(manifest.suite)) checkStageBuild(manifest,meta);
				if(manifest.localWave && manifest.mode==="live") checkLocalStage(manifest,meta,spec,run);
				const key = JSON.stringify(meta.id);
				let row = readJson(join(path,"summary.json"));
				const records = byStage.get(stage) ?? [];
				const cost = costOf(records,rates);
				const expected = [manifest.experiment, spec.task,spec.model,run.label,spec.repeat,stage,run.attempt];
				if (key!==JSON.stringify(expected) || key!==JSON.stringify([row.experiment,row.task,row.model,row.label,row.repeat,row.stage,row.attempt])) {
					throw Error("Stage identity mismatch in "+artifact);
				}
				if (refresh) row = update(row,path,records,cost.semantics);
				if (comparison) {
					const {promptHash,verifierHash,workloadHash,baseHead,settings,requests,limitMs}=meta;
					const responseModels=[...new Set(records.map(r=>r.responseModel).filter(Boolean))].sort();
					row.comparison={promptHash,verifierHash,workloadHash,baseHead,settings,requests,limitMs,responseModels};
				}
				row.qualityPass = qualityPass({ ...row, valid: run.valid });
				if (row.audit?.total !== undefined && row.audit.total !== records.length) throw Error("Ledger and trace counts differ in "+artifact);
				rows.push({ ...row, artifact, key, cost, mode:manifest.mode, suite:spec.suite, level:spec.level, topic:spec.topic,
					track:spec.track, wave:spec.wave, valid:run.valid, rerun:run.attempt>1, attempt:run.attempt, position:run.position,
					runId:run.id, blockId:run.blockId, voidReason:run.reason, failedAttempt:run.failure, finish:run.endedAt,
					timeLimit:meta.limitMs, tokenLimit:meta.tokenLimit, traffic:records.map(({ttftMs,status,queueMs,requestId,durationMs})=>
						row.audit?.streamErrors?.includes(requestId)?[ttftMs,status,queueMs,true,durationMs]:[ttftMs,status,queueMs]),
					pollution:manifest.pollution?.find(x=>x.task===spec.task && x.model===spec.model)?.flag ?? null });
			}
		}
		if (new Set(rows.map(r=>r.key)).size !== rows.length) throw Error("Duplicate result ID");
		const voids = blocks.filter(b=>b.reason).map(({blockId,generation,reason})=>({blockId,generation,reason}));
		const interims = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='interim'").get()
			? db.prepare("SELECT * FROM interim ORDER BY round").all().map(row=>({ ...row,decision:JSON.parse(row.decision) })) : [];
		return {dir,manifest,runs,rows,charges,voids,interims};
	} finally { db.close(); }
}

// A change only to the OCI index (e.g. BuildKit attestation timestamps)
// is acceptable for replay after verifying the exact platform manifest.
export function replacementImage(dir, original) {
	const receipt = join(dir,"resume-platform.json"), evidence = join(dir,"old-platform.json");
	if (!existsSync(receipt) || !existsSync(evidence)) return;
	const mapping=readJson(receipt), old=readJson(evidence);
	if (original !== mapping.original) return;
	if (!/^sha256:[a-f0-9]{64}$/.test(mapping.image) || old.image !== original ||
		old.manifest.digest !== mapping.descriptor || old.manifest.platform.os !== "linux" ||
		!["amd64","arm64"].includes(old.manifest.platform.architecture)) throw Error("Unverified replacement image");
	const platform = "linux/" + old.manifest.platform.architecture;
	const descriptor=execFileSync("docker",["image","inspect","--platform",platform,mapping.image,"--format","{{.Id}}"],
		{env:testEnv(),encoding:"utf8",timeout:15000}).trim();
	if (descriptor!==mapping.descriptor) throw Error("Scorer image content changed");
	return mapping.image;
}
function signature(score, functional = false) {
	return digest(score.checks.filter(c=>!functional || c.name!=="performance").map(({name,ok,group,regression})=>[name,ok,group,!!regression]));
}
function verifyPatch(path,hash) {
	if (digest(readFileSync(path))!==hash) throw Error("Patch checksum mismatch "+path);
}
function verifyScore(result) {
	const computed=scoreChecks(result.checks,{legacyTiming:result.scoring!=="functional" && Object.hasOwn(result.groups??{},"performance")});
	for(const k of ["score","ok","passed","total"]) if(computed[k]!==result[k]) throw Error("Invalid replay score "+k);
}
// Score overlays never replace the original estimand. Use the first matching
// original-verifier replay for budget curves. Report all additional runs.
export function attachReplays(archives,dirs) {
	for (const dir of dirs) {
		const packet=readJson(join(dir,"rescore.json"));
		if (packet.fingerprint) verifySeal(packet);
		const matches=archives.filter(a=>a.manifest.experiment===packet.experiment);
		if (!packet.experiment || matches.length!==1) throw Error("Unrecognized replay experiment");
		const archive=matches[0],rows=archive.rows;
		const index=new Map(packet.results.map(r=>[r.key,r]));
		if(packet.count!==rows.length || packet.results.length!==rows.length || index.size!==rows.length) throw Error("Incomplete replay");
		let identical=0,performanceOnly=0,checkpoints=0;
		for (const row of rows) {
			const item=index.get(row.key);
			if(!item || item.artifact!==row.artifact || item.valid!==row.valid) throw Error("Replay stage mismatch");
			const path=safeArtifact(archive.dir,row.artifact);
			verifyPatch(safeArtifact(path,"changes.patch"),item.patchHash);
			if (row.snapshots?.snapshot && row.snapshots.snapshot!=="snapshots/"+item.patchHash+".patch") throw Error("Final snapshot mismatch");
			if (row.snapshots?.snapshot) verifyPatch(safeArtifact(path,row.snapshots.snapshot),item.patchHash);
			verifyScore(item.result);
			const same=signature(item.result)===signature(row.outcome);
			if(same!==item.identical) throw Error("Inconsistent replay verdict");
			if(same) identical++;
			else if(signature(item.result,true)===signature(row.outcome,true)) performanceOnly++;
			const points=row.snapshots?.checkpoints??[];
			if(item.checkpoints.length!==points.length) throw Error("Replay checkpoint count mismatch");
			for(const [i,c] of item.checkpoints.entries()) {
				const {snapshot}=points[i];
				if(!/^snapshots\/[a-f0-9]{64}\.patch$/.test(snapshot) ||
					!Object.keys(points[i]).every(k=>c[k]===points[i][k])) throw Error("Replay boundary mismatch");
				verifyPatch(safeArtifact(path,snapshot),snapshot.slice(10,-6));
				verifyScore(c);
				checkpoints++;
			}
			if (!packet.allowUpdatedVerifier) row.rescore??=item;
			(row.replays??=[]).push({dir,identical:same,updated:!!packet.allowUpdatedVerifier,elapsed:item.result.elapsed,
				thresholdMs:item.result.checks.find(c=>c.name==="performance")?.thresholdMs,score:functionalScore(item.result),ok:item.result.ok});
		}
		if(identical!==packet.identical || checkpoints!==packet.checkpoints) throw Error("Replay summary mismatch");
		(archive.replays??=[]).push({dir,count:packet.count,identical,performanceOnly,checkpoints,
			updated:!!packet.allowUpdatedVerifier,fingerprint:packet.fingerprint??digest(packet)});
	}
}
export async function rescore(archive, out, { allowUpdatedVerifier=false, onStage, thresholds, resume=false }={}) {
	if (archive.legacy) throw Error("Historical traces support --reanalyze. A frozen base and patch are required to rescore.");
	const results = [];
	for (const row of archive.rows) {
		const path = safeArtifact(archive.dir,row.artifact);
		const meta = readJson(join(path,"manifest.json"));
		if (row.snapshots?.snapshot) {
			const hash=digest(readFileSync(safeArtifact(path,"changes.patch")));
			if(row.snapshots.snapshot!=="snapshots/"+hash+".patch") throw Error("Final patch checksum mismatch");
			verifyPatch(safeArtifact(path,row.snapshots.snapshot),hash);
		}
		const image = replacementImage(archive.dir,meta.image);
		const options = {allowUpdatedVerifier,image,thresholds};
		const receipt=join(out,row.artifact,"rescore.json");
		const proof=digest({key:row.key,meta,options,original:row.outcome,points:row.snapshots?.checkpoints});
		if (resume && existsSync(receipt)) {
			const cache=verifySeal(readJson(receipt));
			if (cache.proof!==proof || cache.item.patchHash!==digest(readFileSync(join(path,"changes.patch")))) {
				throw Error("Changed replay inputs "+row.key);
			}
			results.push(cache.item);
			onStage?.(cache.item);
			continue;
		}
		const result = await rescoreStage(path,"changes.patch",options);
		const scores = new Map([[digest(readFileSync(join(path,"changes.patch"))),result]]);
		const checkpoints = [];
		for (const point of row.snapshots?.checkpoints ?? []) {
			const patch = safeArtifact(path,point.snapshot);
			const hash = digest(readFileSync(patch));
			if (point.snapshot!=="snapshots/"+hash+".patch") throw Error("Snapshot checksum mismatch");
			if (!scores.has(hash)) scores.set(hash,await rescoreStage(path,point.snapshot,options));
			const score=scores.get(hash);
			checkpoints.push({ ...point,score:score.score,scoring:score.scoring,ok:score.ok,passed:score.passed,total:score.total,checks:score.checks });
		}
		const item={key:row.key,artifact:row.artifact,image:image ?? meta.image,result,checkpoints,
			patchHash:digest(readFileSync(join(path,"changes.patch"))),valid:row.valid,
			original:{score:row.outcome.score,elapsed:row.outcome.elapsed,thresholdMs:meta.thresholdMs},
			identical:signature(result)===signature(row.outcome)};
		saveJson(receipt,resume?seal({proof,item}):item);
		results.push(item);
		onStage?.(item);
	}
	const summary=seal({ experiment:archive.manifest.experiment,count:results.length, identical:results.filter(r=>r.identical).length,
		checkpoints:results.reduce((n,r)=>n+r.checkpoints.length,0),allowUpdatedVerifier,thresholds,results });
	saveJson(join(out,"rescore.json"),summary);
	return summary;
}
