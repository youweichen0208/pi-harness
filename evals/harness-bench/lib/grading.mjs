import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { testEnv } from "../../../tests/lib/test-env.mjs";
import { defaultImage } from "./build.mjs";
import { bindMount, sandboxArgs } from "./target.mjs";
import { fingerprint } from "./evidence.mjs";
import { digest } from "./relay.mjs";

const exec = promisify(execFile);
const entry = readFileSync(new URL("./grade-entry.mjs", import.meta.url), "utf8");
const workload = fileURLToPath(new URL("./workload.mjs",import.meta.url));
export const workloadHash = digest(readFileSync(workload));
export const benchmarkFor = task => ["C1","C2","C3"].includes(task)?task:undefined;
const average = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
export function scoreChecks(checks, { legacyTiming = false } = {}) {
	const groups = new Map(), regressions = [];
	if (!Array.isArray(checks) || checks.some(c => typeof c.name !== "string" || typeof c.ok !== "boolean")) throw Error("Invalid verifier result");
	for (const check of checks) {
		// The three-times runtime bound gates delivery. It is not an
		// additional public feature, and must not move H1–H5 when timing jitters.
		if (!legacyTiming && check.name === "performance") continue;
		if (check.regression || check.name === "repo_tests_pass") regressions.push(Number(!check.ok));
		else {
			const key = check.group ?? check.name;
			if (!groups.has(key)) groups.set(key, []);
			groups.get(key).push(Number(check.ok));
		}
	}
	const scores = Object.fromEntries([...groups].map(([k, v]) => [k, average(v)]));
	const passed = checks.filter(c => c.ok).length;
	return { checks, passed, total: checks.length, ok: !!groups.size && passed === checks.length, groups: scores,
		score: average(Object.values(scores)), scoring: legacyTiming ? "legacy" : "functional", regressionRate: regressions.length ? average(regressions) : null };
}
export function functionalScore(result) {
	if (result.scoring==="functional" || !result.checks?.some(c=>c.name==="performance")) return result.score;
	return scoreChecks(result.checks).score;
}

// Resolve known revisions by content. Never trust executable paths from an archive.
export function replayInputs(spec,meta,{allowUpdatedVerifier=false,updated=false}={}) {
	const v1=fileURLToPath(new URL("../versions/v1/",import.meta.url));
	const candidates=[spec.verifier];
	if(["C3","B1","B3","B4"].includes(spec.task)) candidates.push(join(v1,spec.task,"grader"));
	const verifier=allowUpdatedVerifier?spec.verifier:candidates.find(p=>fingerprint(p)===meta.verifierHash);
	if(!verifier) throw Error("Scorer changed since run");
	const workloadFile=updated || !meta.workloadHash?workload:
		[workload,join(v1,"workload.mjs")].find(p=>digest(readFileSync(p))===meta.workloadHash);
	if(!workloadFile) throw Error("Performance workload changed since run");
	return {verifier,workloadFile};
}

/** Only a throwaway copy can be modified by the candidate during grading.
 * No control channel, network, agent profile, parent directory or credentials. */
export async function grade({ workspace, verifier, image = defaultImage, stage = 1, seed = 1, quota, thresholdMs, benchmarkTask, workloadFile=workload, timeout = 150000 }) {
	const name = "pi-grade-" + randomUUID();
	const directory = lstatSync(verifier).isDirectory();
	const python = directory ? existsSync(join(verifier, "verify.py")) : verifier.endsWith(".py");
	const dst = directory ? "/hidden" : "/hidden/verify." + (python ? "py" : "mjs");
	const env = testEnv();
	if(benchmarkTask && !benchmarkFor(benchmarkTask))throw Error("Invalid performance task");
	const options = JSON.stringify({ stage, seed, python, benchmarkTask });
	const args = ["run", "--rm", "--pull=never", "--name", name, "--user", "1000:1000", ...sandboxArgs(quota),
		"--tmpfs", "/work:rw,mode=1777,size=512m,nosuid,nodev", ...bindMount(workspace, "/input", true),
		...bindMount(verifier, dst, true),
		...(benchmarkTask ? bindMount(workloadFile,"/judge/workload.mjs",true) : []),
		...(python ? bindMount(fileURLToPath(new URL("./judge.py", import.meta.url)), "/judge/judge.py", true) : []), "-e", "HOME=/tmp", "-e", "SCORING_OPTIONS=" + options, image, "node", "--input-type=module", "-e", entry];
	let output;
	try {
		const { stdout } = await exec("docker", args, { timeout, env, maxBuffer: 8 * 1024 * 1024 });
		output = stdout.trim().split("\n").findLast(line => line.startsWith("BENCH_RESULT "));
	} catch (error) {
		await exec("docker", ["rm", "-f", name], { env, timeout: 10000 }).catch(() => {});
		if ([125, 126, 127].includes(error.code) || error.code === "ENOENT") throw Error("Scoring environment " + (error.stderr ?? error.code).toString().slice(-500));
		return scoreChecks([{ name: "verifier_exit", ok: false, detail: String(error.stderr || error.signal || error.code).slice(-800) }]);
	}
	if (!output) return scoreChecks([{ name: "missing_result", ok: false }]);
	const data = JSON.parse(output.slice("BENCH_RESULT ".length));
	const {checks,verificationMs,samples}=data;
	const measured=Array.isArray(samples) && samples.length===3 && samples.every(n=>Number.isFinite(n) && n>0);
	const elapsed=benchmarkTask ? (measured?samples.toSorted((a,b)=>a-b)[1]:null) : data.elapsed;
	if (thresholdMs) checks.push({ name: "performance", ok: elapsed!=null && elapsed <= thresholdMs, elapsed, thresholdMs });
	return { ...scoreChecks(checks), elapsed, verificationMs, samples, ...(benchmarkTask && {workloadHash:digest(readFileSync(workloadFile))}) };
}

// A release stage must be complete. Older archives classify a timing-only
// failure as "model", so reconstruct the non-timing result from its checks.
export function qualityPass(row) {
	const checks = row.outcome?.checks;
	if (row.valid === false || row.end !== "done" || row.error || !row.audit?.ok || !row.hygiene?.clean ||
		!Array.isArray(checks) || !checks.length) return false;
	if (row.failure && !(row.failure === "model" && checks.some(c => c.name === "performance" && !c.ok))) return false;
	return scoreChecks(checks.filter(c => c.name !== "performance")).ok;
}
