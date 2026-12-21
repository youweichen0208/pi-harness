#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { scratch } from "./lib/build.mjs";
import { size as designSize, mainTasks, probes, releaseSuites } from "./lib/design.mjs";
import { parseCli, planned } from "./lib/options.mjs";
import { readJson, saveJson } from "./lib/evidence.mjs";
import { localInputs, prepare, prepareCandidate, seal, verifySeal, checkBuild, builtFile } from "./lib/provenance.mjs";
import { evidencePaths, pricesFor } from "./lib/qualification.mjs";
import { schedule } from "./lib/schedule.mjs";
import { gateway, probeMapping, relaySecret } from "./lib/gateway.mjs";
import { probePollution } from "./lib/pollution.mjs";
import { taskSpec } from "./lib/catalog.mjs";
import { calibrate } from "./lib/calibrate.mjs";
import { parity } from "./lib/parity.mjs";
import { attachReplays, loadExperiment, rescore } from "./lib/archive.mjs";
import { candidateBuild, checkCandidate, baselineEvidence, reserveHoldout } from "./lib/release-build.mjs";
import { writeReports } from "./lib/outputs.mjs";

const help = [
	"npm run eval:harness -- [--dry-run | --live] [options]",
	"  --plan                                   Print the N/C design without starting Docker or contacting a model",
	"  --gateway-models original|plain          Use the registered names or omit vendor prefixes on the wire",
	"  --prepare                                Verify locks, build this checkout, pin images and source trees",
	"  --suite custom                           Default runs K1,K2,K3 on N,C offline",
	"  --wave 1 --seed N --out DIR              A new or empty archive directory",
	"  --tasks CSV --matrix N,C --repeats N  Custom design, --arms is an alias",
	"  --model ID | --models CSV                Custom model selection, all roles use high",
	"  --concurrency 1..4 (release 1..6) --upstream-concurrency 1..16 --global-request-budget N",
	"  --context-window N --reserve-tokens N --keep-recent-tokens N",
	"  --max-requests N --timeout-sec N --min-interval-ms N",
	"  --resume DIR                             Resume a sealed experiment, skipping finished cells",
	"  --progress DIR                           Read request and job counts without computing interim results",
	"  --reanalyze DIR                          Rebuild reports offline from traces, including historical data",
	"  --release-report DIR [--study DIR] [--notes FILE]  Release quality, diagnostics and local evidence",
	"  --paused  Offline --timing-study or --release-report for a paused C3-D only. No release decision.",
	"  --compare-releases OLD --against NEW     Compare matched archives or two release evidence folders offline",
	"  --timing-study DIR --evidence DIR         P0 or C3-D paired 40/80-event timing study, offline",
	"  --rescore DIR [--allow-updated-verifier [--evidence DIR]]  Regrade frozen patches",
	"  --calibrate [--tasks CSV] | --parity | --gates",
	"  --live --mapping-probe | --live --recall-probe --mapping FILE | --live --capacity",
	"  --p0 --evidence DIR --approval FILE      Validate P0 evidence and reviewed mapping",
	"  --freeze --pilot DIR --evidence DIR      Analyze pilot and freeze the formal design",
	"  --analyze --evidence DIR                 Analyze archived phases and write local reports",
	"  --mapping FILE --approval FILE --evidence DIR --pilot DIR",
	"  --anthropic-base-url URL --anthropic-auth-env NAME | --auth-stdin",
	"  --auth-style bearer|x-api-key             Secrets stay in the host relay",
].join("\n");
const id = () => new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0,8);
const print = data => console.log(JSON.stringify(data,null,2));
function output(options) {
	const out = options.out ?? join(scratch,"runs",options.action+"-"+id());
	if (existsSync(out) && readdirSync(out).length) throw Error("Archive is not empty. Use --resume for an existing experiment.");
	mkdirSync(out,{recursive:true,mode:0o700});
	return out;
}
async function connect(options, style=options.authStyle) {
	let key;
	if (options.authStdin) {
		key=await relaySecret();
	} else {
		key=process.env[options.authEnv];
		if (key) delete process.env[options.authEnv];
	}
	if (!key?.trim()) throw Error("Missing host relay credential");
	return { ...gateway(options.baseUrl,key.trim(),options.gatewayModels),authStyle:style };
}
function mappingFor(options, connection) {
	const path=options.mapping ?? (options.evidence && join(evidencePaths(options.evidence).mapping,"mapping.json"));
	if (!path) throw Error("Supply the gateway probe --mapping file");
	const observed=readJson(path);
	if (observed.gatewayId!==connection.gatewayId || options.models.some(m=>!observed.mapping[m]?.length)) throw Error("Gateway or model mapping mismatch");
	return observed;
}
async function run(options) {
	let manifest,connection,out;
	if (options.action==="resume") {
		out=options.source;
		manifest=verifySeal(readJson(join(out,"manifest.json")));
		if (manifest.provenance?.protocol !== 95) throw Error("Resume historical runs in the frozen v94 checkout");
		if (manifest.kind==="local-wave") {
			const { localFull }=await import("./lib/local-wave.mjs");
			return localFull(options,{output,connect});
		}
		if (manifest.localWave) throw Error("Resume the local wave root, not a single phase");
		const inputs=localInputs(manifest.blocks.map(b=>b.task),builtFile,{release:releaseSuites.includes(manifest.suite)});
		checkBuild(manifest.provenance,inputs.provenance);
		checkBuild(manifest.images,inputs.images);
		if(manifest.candidate) checkCandidate(manifest.candidate);
		if (manifest.mode==="live") {
			connection=await connect(options,manifest.authStyle);
			if (connection.gatewayId!==manifest.gatewayId) throw Error("Cannot resume with a different gateway");
		}
	} else {
		let {blocks, budget, ...size}=planned(options);
		const {mode,suite,seed,concurrency,upstreamConcurrency,maxRequests,timeoutMs,minIntervalMs,contextWindow,reserveTokens,
			keepRecentTokens,authStyle}=options;
		const release=releaseSuites.includes(suite);
		const inputs=localInputs(blocks.map(b=>b.task),builtFile,{release});
		let extra={};
		if (mode==="dry-run" && options.evidence) {
			const { thresholdsFor }=await import("./lib/qualification.mjs");
			extra.thresholds=thresholdsFor(options.evidence,blocks,inputs);
		}
		if (options.candidateBuild) extra.candidate=candidateBuild(options.candidateBuild,inputs);
		if (mode==="live") {
			connection=await connect(options);
			if (["custom","P0"].includes(suite) || release) {
				const observed=mappingFor(options,connection);
				if(release) {
					const {readMapping}=await import("./lib/qualification.mjs");
					const verified=readMapping(evidencePaths(options.evidence).mapping);
					if(verified.gatewayId!==connection.gatewayId || !isDeepStrictEqual(verified.mapping,observed.mapping)) {
						throw Error("Live model mapping differs from the verified gateway probe");
					}
				}
				extra={...extra,mapping:observed.mapping,observed};
				if(suite==="VERIFY") extra.baseline=baselineEvidence(loadExperiment(options.baseline,{refresh:true}),inputs,observed);
				if (options.evidence) {
					const { thresholdsFor }=await import("./lib/qualification.mjs");
					extra.thresholds=thresholdsFor(options.evidence,blocks,inputs);
				} else if (suite!=="custom") throw Error("Supply --evidence with calibrated C3 performance thresholds");
			} else {
				const { formalInputs }=await import("./lib/qualification.mjs");
				extra=formalInputs(options,inputs,connection.gatewayId);
				if (extra.duration) {
					const { plannedAfterFreeze }=await import("./lib/pilot.mjs");
					blocks=plannedAfterFreeze(blocks,extra.duration);
					const reduced=designSize(blocks);
					size={...reduced,phases:[{suite,...reduced}]};
					budget=options.globalBudget ?? reduced.requests;
				}
			}
			const {dockerResources,resourceSlots}=await import("./lib/capacity.mjs");
			if (concurrency>resourceSlots(dockerResources(),inputs.quota,release?6:4)) throw Error("Agent and scorer quotas exceed Docker resources");
		}
		out=output(options);
		manifest=seal({version:3,experiment:id(),startedAt:new Date().toISOString(),mode,suite,seed,budget,blocks,size,concurrency,
			upstreamConcurrency,maxRequests,timeoutMs,minIntervalMs,contextWindow,reserveTokens,keepRecentTokens,authStyle,
			gatewayId:connection?.gatewayId,...inputs,...extra});
		saveJson(join(out,"manifest.json"),manifest,{exclusive:true});
	}
	reserveHoldout(scratch,manifest,options.action==="resume");
	const controller=new AbortController();
	function cancel() { controller.abort(); }
	for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,cancel);
	console.log("Archive",out);
	try {
		const interim=manifest.suite==="P3-W1" && manifest.mode==="live"
			? (await import("./lib/analysis.mjs")).interimFor(out,manifest.analysisImage) : undefined;
		const result=await schedule(out,{...manifest,connection,interim,signal:controller.signal,
			onStage:s=>console.log(s.model,s.task,s.label,"r"+s.repeat,"s"+s.stage,"a"+s.attempt,
				s.failure ?? "passed",s.outcome.passed+"/"+s.outcome.total,"audit",s.audit.matched+"/"+s.audit.total),
			onFinish:(job,r)=>{ if (r.environmentError) console.error("Environment failure",job.task,job.label,r.environmentError); },
			onReplace:r=>console.warn("Replacing",r.replacement.id,r.reason),
		});
		const loaded=loadExperiment(out);
		await writeReports(loaded,out);
		if (releaseSuites.includes(manifest.suite) && !result.interrupted && !result.paused.length && !result.pending &&
			!existsSync(join(out,"release"))) {
			const {releaseOutput}=await import("./lib/release-output.mjs");
			await releaseOutput(loadExperiment(out,{refresh:true}),join(out,"release"));
		}
		print(result);
		if (result.interrupted) process.exitCode=130;
		else if (result.paused.length || result.pending) process.exitCode=2;
	} finally {
		for (const signal of ["SIGINT","SIGTERM"]) process.off(signal,cancel);
	}
}
async function main() {
	const options=parseCli(process.argv.slice(2));
	const {action}=options;
	if (action==="help") return console.log(help);
	// Historical archives stay readable. Never label a native build as an extension arm.
	if (["plan", "run", "parity"].includes(action)) {
		options.matrix ??= ["N", "C"];
		if (options.suite !== "custom" || options.planTrigger || options.matrix.some(a => !["N", "C"].includes(a))) {
			throw Error("Native v95 runs support only --suite custom --matrix N,C. Use the frozen v94 checkout for workflow experiments.");
		}
	}
	if (["local-full", "prepare-candidate", "calibrate-local"].includes(action)) throw Error("Use the frozen v94 checkout for workflow experiments");
	if (action==="progress") {
		if (readJson(join(options.source,"manifest.json")).kind==="local-wave") {
			const { waveProgress }=await import("./lib/local-wave.mjs");
			return print(waveProgress(options.source));
		}
		const {readProgress}=await import("./lib/progress.mjs");
		return print(readProgress(options.source));
	}
	if (action==="local-full") {
		const { localFull }=await import("./lib/local-wave.mjs");
		return localFull(options,{output,connect});
	}
	if (action==="plan") {
		const {blocks,...overview}=planned(options);
		if (options.out) saveJson(join(output(options),"design.json"),{ ...overview,blocks });
		return print(overview);
	}
	if (action==="compare-releases") {
		const {compareReleases}=await import("./lib/comparison.mjs");
		const out=output(options);
		await compareReleases(options.source,options.against,out);
		return console.log("Release comparison",join(out,"index.html"));
	}
	if (action==="release-report") {
		const {releaseOutput}=await import("./lib/release-output.mjs");
		const archive=loadExperiment(options.source,{refresh:true});
		const out=output(options);
		await releaseOutput(archive,out,options.study,options.notes?readJson(options.notes):undefined,{paused:options.paused});
		return console.log("Release report",join(out,"index.html"));
	}
	if (action==="timing-study") {
		const {timingStudy}=await import("./lib/stability.mjs");
		return print(await timingStudy(loadExperiment(options.source,{refresh:true}),evidencePaths(options.evidence).calibrated,output(options),{paused:options.paused}));
	}
	if (action==="prepare") {
		const inputs=await prepare();
		const {prepareAnalysis}=await import("./lib/analysis.mjs");
		return print({inputs,analysisImage:prepareAnalysis()});
	}
	if (action==="prepare-candidate") return print(await prepareCandidate(output(options)));
	if (action==="run" || action==="resume") return run(options);
	if (action==="reanalyze" || action==="rescore") {
		const prices=options.approval ? pricesFor(readJson(options.approval)) : undefined;
		const archive=loadExperiment(options.source,{refresh:true,prices});
		const out=output(options);
		if (action==="rescore") {
			if (options.evidence) {
				const { thresholdsFor }=await import("./lib/qualification.mjs");
				options.thresholds=thresholdsFor(options.evidence,archive.manifest.blocks);
			}
			const {results,...stats}=await rescore(archive,out,options);
			print(stats);
			if (stats.count!==stats.identical && !options.allowUpdatedVerifier) process.exitCode=2;
			attachReplays([archive],[out]);
		}
		await writeReports(archive,out);
		return console.log("Report",out);
	}
	if (action==="calibrate" || action==="calibrate-local") {
		const tasks=options.suite==="C3-D" ? ["C3"] : options.suite==="VERIFY" ? [...probes,"V1"] : options.tasks ?? mainTasks.concat(probes);
		const inputs=localInputs(tasks,builtFile,{release:action==="calibrate-local" || releaseSuites.includes(options.suite)});
		const out=output(options);
		saveJson(join(out,"inputs.json"),seal(inputs));
		const results=await calibrate({out,tasks,...inputs,quotas:inputs.quota});
		if (results.some(r=>!r.ok)) process.exitCode=1;
		return;
	}
	if (action==="parity") {
		const tasks=["C3","A1","B3","B4"];
		const {images}=localInputs(tasks);
		const productImage=verifySeal(readJson(builtFile)).images["pi-bench:product-v95"];
		const out=output(options),all=[];
		for (const task of tasks) {
			const image=images[task];
			const rows=await parity({out:join(out,task),models:options.models,source:taskSpec(task).source,image,productImage});
			all.push({task,image,productImage,rows});
			console.log(task,rows.map(r=>r.ok));
			saveJson(join(out,"platforms.json"),all);
			if (rows.some(r=>!r.ok)) process.exitCode=1;
		}
		return;
	}
	if (action==="mapping-probe") {
		const connection=await connect(options);
		return print(await probeMapping({outDir:output(options),connection,budget:options.globalBudget ?? 60}));
	}
	if (action==="recall-probe") {
		const connection=await connect(options);
		const {mapping}=mappingFor(options,connection);
		if (options.models.length*(options.tasks?.length ?? 3) > (options.globalBudget ?? 9)) throw Error("Insufficient probe budget");
		const rows=await probePollution({out:output(options),connection,mapping,models:options.models,tasks:options.tasks,maxTokens:options.recallMaxTokens});
		if (rows.some(r=>!r.ok)) process.exitCode=2;
		return;
	}
	const { operation }=await import("./lib/operations.mjs");
	await operation(options,{output,connect});
}
try { await main(); }
catch (error) {
	console.error("Benchmark stopped.",error.message);
	process.exitCode=1;
}
