import { isDeepStrictEqual } from "node:util";
import { design, mainTasks } from "./design.mjs";
import { waveModels } from "./gateway.mjs";
import { functionalScore } from "./grading.mjs";
import { contrast, effectPairs, factorial, mean, primaryData } from "./statistics.mjs";

const maintenance = mainTasks.filter(t => /^[AB]/.test(t));
const scenarios = [
	{ name: "简单 Bug 修复", source: "K1", suite: "K", tasks: ["K1"] },
	{ name: "强耦合深度推理", source: "K3", suite: "K", tasks: ["K3"] },
	{ name: "大型成熟仓库维护", source: maintenance.join("、"), tasks: maintenance },
	{ name: "多模块并行开发", source: "K4", suite: "K", tasks: ["K4"] },
	{ name: "前后端完整产品", source: "C3 S4 管理界面及 API", tasks: ["C3"], stage: 4 },
	{ name: "长时间持续开发", source: "C3 四阶段等权", tasks: ["C3"] },
	{ name: "超长上下文任务", source: "P4 C3 S1 · 64K 上限", suite: "P4", tasks: ["C3"] },
];

export function recommendation(main, subset) {
	if (!Number.isFinite(main?.adjusted) || main.adjusted >= .05 ||
		![main.lower, main.upper, subset?.lower, subset?.upper].every(Number.isFinite)) return null;
	if (main.lower > 0 && subset.lower > 0) return "H111";
	if (main.upper < 0 && subset.upper < 0) return "N";
	return null;
}

// These probes have no eight-arm factorial design. Do not interpret an H111
// vs H000 contrast as evidence for any one of its three components.
function probePairs({ suite, tasks: [task] }, runs, archives, freeze) {
	const repeats = freeze?.duration?.maxRepeat?.[suite];
	if (!freeze?.ok || !freeze.fingerprint || !Number.isSafeInteger(repeats) || repeats < 1) return;
	const matching = archives.map(a => a.manifest).filter(m => m.suite === suite && m.mode === "live" &&
		m.freeze === freeze.fingerprint && m.p0 === freeze.p0 && m.seed === freeze.seed);
	if (matching.length !== 1) return;
	const approved = design({ suite, seed: freeze.seed }).filter(b => b.repeat <= repeats);
	const [manifest] = matching;
	if (!isDeepStrictEqual(manifest.blocks, approved)) return;
	const topic = suite === "K" ? "probes" : "64k";
	const paired = runs.filter(r => r.experiment === manifest.experiment && r.task === task && r.suite === suite &&
		r.topic === topic && r.track === "natural" && ["N", "H111"].includes(r.arm) && r.valid && r.mode === "live");
	if (paired.length !== waveModels.length * repeats * 2) return;
	for (const b of approved.filter(b => b.topic === topic && b.task === task)) {
		for (const { arm, label } of b.variants.filter(v => v.arm === "N" || v.arm === "H111")) {
			const cell = paired.filter(r => r.repeat === b.repeat && r.model === b.model && r.arm === arm && r.label === label);
			if (cell.length !== 1 || !cell[0].audited || !Number.isFinite(cell[0].score) || cell[0].score < 0 || cell[0].score > 1) return;
		}
	}
	return { h1: paired };
}

export function taskDecisions({ runs, rows = [], stats, archives = [], freeze }) {
	// A successful fit is evidence that the primary design, provenance,
	// receipts and audited sample were checked by analyzeArchives.
	const primary = stats ? primaryData(runs, { repeats: stats.repeats }) : null;
	const stages = rows.filter(r => r.valid && r.mode === "live" && r.suite === "P3-W1" &&
		r.task === "C3" && r.stage === 4 && r.audit?.ok);
	return scenarios.map(scenario => {
		const { name, source, tasks, suite, stage } = scenario;
		const empty = { name, source, perArm: 0, native: null, harness: null, difference: null, components: null, recommendation: null };
		let data;
		if (suite) data = probePairs(scenario, runs, archives, freeze);
		else if (primary && stage) {
			if (!stages.length) return empty;
			data = primaryData(stages.map(r => ({ ...r, audited: true, score: functionalScore(r.outcome) })),
				{ tasks, repeats: stats.repeats });
		} else if (primary) {
			const include = r => tasks.includes(r.task);
			data = { h1: primary.h1.filter(include), components: primary.components.filter(include) };
		}
		if (!data) return empty;
		const pairs = effectPairs(data.h1);
		const difference = contrast(pairs.map(p => p.H111.score - p.N.score));
		const effects = data.components && factorial(data.components);
		const components = effects ? { Plan: effects.Plan, Subagent: effects.Subagent, Background: effects.Background } : null;
		return { name, source, perArm: data.h1.length / 2, native: mean(pairs.map(p => p.N.score)),
			harness: mean(pairs.map(p => p.H111.score)), difference, components,
			recommendation: suite ? null : recommendation(stats.hypotheses.H1, difference) };
	});
}
