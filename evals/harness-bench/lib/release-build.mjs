import { join } from "node:path";
import { readJson,saveJson } from "./evidence.mjs";
import { verifySeal, imageId, checkBuild } from "./provenance.mjs";
import { defaultImage } from "./build.mjs";
import { releaseStudy } from "./release.mjs";
import { isDeepStrictEqual as equal } from "node:util";

// Keep the labels in the ledger and H111 in the actual product. Both labels
// use exactly the same scorer and public prompts.
export function executionBuild(a,options,fallback) {
	const scorerImage=options.images?.[a.task]??fallback;
	const alternate=a.suite==="VERIFY" && a.label==="H111-next";
	if (!alternate) return {image:scorerImage,scorerImage,provenance:options.provenance};
	if(!options.candidate) {
		if(options.mode!=="dry-run") throw Error("Missing frozen candidate");
		return {image:scorerImage,scorerImage,provenance:options.provenance};
	}
	const {image,productHash,sourceHash,buildId,gitHead}=options.candidate;
	return { image,scorerImage,provenance:{...options.provenance,productHash,sourceHash,buildId,gitHead} };
}
export function checkStageBuild(manifest,stage) {
	const {image,scorerImage,provenance}=executionBuild(stage,manifest);
	// Early C3 archives used a single, implicit image for both roles.
	const scorer=stage.scorerImage??(manifest.suite==="C3-D"?stage.image:undefined);
	if(stage.suite!==manifest.suite || !image || stage.image!==image || scorer!==scorerImage ||
		!equal(stage.quota,manifest.quota)) throw Error("Wrong release stage image or resource quota");
	checkBuild(stage,provenance);
	const {contextWindow,reserveTokens,keepRecentTokens}=manifest;
	if(!equal(stage.settings,{contextWindow,reserveTokens,keepRecentTokens,thinkingLevel:"high",maxTokens:32768})) {
		throw Error("Changed release generation settings");
	}
}

export function checkCandidate(candidate,inspect=imageId) {
	const ids=[candidate?.image,candidate?.productImage];
	if(ids[0]===ids[1] || ids.some(id=>!/^sha256:[a-f0-9]{64}$/.test(id) || inspect(id)!==id)) throw Error("Frozen candidate image unavailable");
}
export function candidateBuild(file,inputs,inspect=imageId) {
	const m=verifySeal(readJson(file));
	const current=inputs.provenance;
	if(m.kind!=="candidate" || m.clean!==true || !/^[a-f0-9]{40,64}$/.test(m.gitHead)) throw Error("Clean candidate commit required");
	for(const k of ["sdk","protocol","adapterHash","host","arch","node","docker"]) {
		if(!current[k] || m[k]!==current[k]) throw Error("Candidate platform mismatch "+k);
	}
	if(["productHash","sourceHash"].some(k=>!/^[a-f0-9]{64}$/.test(m[k]) || m[k]===current[k])) throw Error("Expected a distinct candidate build");
	const candidate={productHash:m.productHash,sourceHash:m.sourceHash,buildId:m.fingerprint,image:m.images[m.protocol === 94 ? "pi-bench:wave1" : defaultImage],
		productImage:m.images[m.protocol === 94 ? "pi-bench:product" : "pi-bench:product-v95"],gitHead:m.gitHead};
	checkCandidate(candidate,inspect);
	if(Object.values(inputs.images).includes(candidate.image)) throw Error("Candidate agent matches current build");
	return candidate;
}
export function baselineEvidence(archive,inputs,observed) {
	const m=verifySeal(archive.manifest);
	const report=releaseStudy(archive);
	if(!report.startCandidate || archive.runs.some(r=>r.status==="running") || !equal(m.quota,inputs.quota) ||
		m.gatewayId!==observed.gatewayId || !equal(m.mapping,observed.mapping)) throw Error("Need a complete qualifying C3-D diagnostic on this gateway");
	const {sourceHash,productHash,adapterHash,sdk,protocol,taskHash}=inputs.provenance;
	checkBuild(m.provenance,{sourceHash,productHash,adapterHash,sdk,protocol,taskHash});
	if(Object.values(inputs.images).some(image=>image!==m.images.C3)) throw Error("Baseline image changed");
	return {experiment:m.experiment,fingerprint:m.fingerprint,gap:report.gap};
}

export function reserveHoldout(root,manifest,resume=false) {
	if(manifest.suite!=="VERIFY" || manifest.mode!=="live")return;
	const hash=manifest.provenance.holdoutHash;
	if(!/^[a-f0-9]{64}$/.test(hash)) throw Error("Unsealed holdout");
	const file=join(root,"holdout-use","V1-"+hash+".json");
	const use={experiment:manifest.experiment,manifest:manifest.fingerprint};
	if(resume) {
		if(!equal(readJson(file),use))throw Error("Holdout retired by another experiment");
	} else saveJson(file,use,{exclusive:true});
}
