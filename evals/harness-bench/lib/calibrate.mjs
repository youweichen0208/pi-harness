import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { grade, benchmarkFor, workloadHash } from "./grading.mjs";
import { mainTasks, probes, stageCount } from "./design.mjs";
import { taskSpec, gradeInputs } from "./catalog.mjs";
import { digest } from "./relay.mjs";

export const variants = ["initial", "reference", "alternate", "mutant1", "mutant2", "mutant3"];
const fourth = {
	"B1-1":"mask_and_redact_errors", "B3-1":"response_cache_policy",
	"B4-1":"slot_held_through_send", "C3-2":"fifo_bounded_claims",
};
export const variantsFor = (task,stage) => fourth[task+"-"+stage] ? [...variants,"mutant4"] : variants;
export function targetedMutation(task,stage,variant,checks) {
	if (variant !== "mutant4") return true;
	const target = checks.find(c => c.name === fourth[task+"-"+stage]);
	if (!target || target.ok) return false;
	const queue = target.diagnostics?.parts;
	return task !== "C3" || queue?.claims === false && queue.peak && queue.fifo && queue.processed;
}
export async function calibrate({ out, tasks = mainTasks.concat(probes), selected, quotas, images = {} }) {
	mkdirSync(out, { recursive: true });
	const results = [];
	for (const task of tasks) for (let stage = 1; stage <= stageCount(task); stage++) {
		const spec = taskSpec(task, stage);
		const group = { task, stage, promptHash: digest(readFileSync(spec.promptFile, "utf8")), checks: {} };
		if (benchmarkFor(task)) group.workloadHash=workloadHash;
		const required=variantsFor(task,stage);
		for (const variant of selected ?? required) {
			const tmp = mkdtempSync(join(tmpdir(), "pi-cal-")), workspace = join(tmp, "work");
			try {
				gradeInputs(spec, workspace, variant);
				const params = { workspace, verifier: spec.verifier, image: images[task] ?? spec.image, stage, quota: quotas, benchmarkTask:benchmarkFor(task) };
				const result = await grade(params);
				if (task.startsWith("C") && variant === "reference" && result.ok) {
					if (!result.elapsed) throw Error("Reference workload failed "+task+"-"+stage);
					const samples = [result.elapsed];
					for (let trial = 0; trial < 2; trial++) {
						const sample = await grade(params);
						if (!sample.ok || !sample.elapsed) throw Error("Unstable reference " + task + "-" + stage);
						samples.push(sample.elapsed);
					}
					group.performanceSamples = samples;
					group.thresholdMs = 3 * [...samples].sort((a, b) => a - b)[1];
				}
				const expected = ["reference", "alternate"].includes(variant);
				const valid = targetedMutation(task, stage, variant, result.checks) &&
					result.ok === expected && (!expected || !group.thresholdMs || result.elapsed>0 && result.elapsed <= group.thresholdMs)
					&& !result.checks.some(c => ["verifier_exit", "missing_result"].includes(c.name) || variant.startsWith("mutant") && c.name === "unloadable");
				group.checks[variant] = { expected, valid, ...result };
				console.log(task, stage, variant, result.passed + "/" + result.total, valid ? "OK" : "FAIL",
					...(!valid ? result.checks.filter(c => !c.ok).slice(0, 3).map(c => c.name + " " + c.detail?.slice(0, 170)) : []));
			} finally { rmSync(tmp, { force: true, recursive: true }); }
		}
		group.ok = required.every(v => group.checks[v]?.valid);
		results.push(group);
		writeFileSync(join(out, task + "-" + stage + ".json"), JSON.stringify(group, null, 2));
	}
	return results;
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
	const results = await calibrate({ out: resolve(process.argv[2]), tasks: process.argv[3]?.split(","), selected: process.argv[4]?.split(",") });
	if (results.some(r => Object.values(r.checks).some(c => !c.valid))) process.exitCode = 1;
}
