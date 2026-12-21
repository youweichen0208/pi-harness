export const arms = ["N", "C", "H000", "H100", "H010", "H001", "H110", "H101", "H011", "H111"];
import { createHash } from "node:crypto";
import { waveModels } from "./gateway.mjs";

export const mainTasks = ["A1", "A4", "A5", "B1", "B3", "B4", "C1", "C2", "C3"];
export const pilots = ["A1", "A4", "B1", "B3", "C2", "C3"];
export const probes = ["K1", "K2", "K3", "K4", "K5", "K6"];
export const aliases = { "t1-quick-fix": "K1", "t2-task-hub": "K2", "t3-ledger": "K3" };
export const armAliases = { "native-pi": "N", "pi-harness": "H111" };
export const releaseSuites = ["C3-D", "VERIFY"];
export const stageCount = task => task === "C3" || task === "V1" ? 4 : 1;
export const phases = ["P0", "P1", "P3-W1", "P3-R", "K", "P4"];
const limits = { L4: [240, 90], L5: [480, 150], L6: [300, 75], K1: [120, 12], K2: [300, 30], K3: [400, 45], K: [140, 45] };
export function budget(task) {
	if (![...mainTasks, ...probes, "V1"].includes(task)) throw Error("Unknown task " + task);
	const level = probes.includes(task) ? task : stageCount(task) === 4 ? "L6" : ["A1", "B1", "C1"].includes(task) ? "L4" : "L5";
	const [requests, minutes] = limits[level] ?? limits.K;
	return { level, requests, ms: minutes * 60000 };
}
export const hashSeed = value => createHash("sha256").update(String(value)).digest().readUInt32BE();
export function random(seed) {
	let state = hashSeed(seed);
	return () => {
		state = (state + 0x6D2B79F5) >>> 0;
		let t = Math.imul(state ^ state >>> 15, state | 1);
		t ^= t + Math.imul(t ^ t >>> 7, t | 61);
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
}
export function williams(seed) {
	const rand = random(seed), symbols = [...arms];
	for (let i = symbols.length - 1; i > 0; --i) {
		const j = Math.floor(rand() * (i + 1));
		[symbols[i], symbols[j]] = [symbols[j], symbols[i]];
	}
	return symbols.map((_, i) => [0, 1, 9, 2, 8, 3, 7, 4, 6, 5].map(x => symbols[(i + x) % 10]));
}
export function batches(variants, concurrency) {
	if (!Number.isInteger(concurrency) || concurrency <= 0) throw Error("Invalid concurrency");
	const max = Math.min(concurrency, 4), count = Math.ceil(variants.length / max);
	return Array.from({ length: count }, (_, i) =>
		variants.slice(Math.ceil(i * variants.length / count), Math.ceil((i + 1) * variants.length / count)));
}
const variant = arm => ({ arm, label: arm });
const pair = ["N", "H111"];
const four = [1, 2, 3, 4];
function validate(values, allowed) {
	if (!values?.length || values.some(v => !v || allowed && !allowed.includes(v)) || new Set(values).size !== values.length) {
		throw Error("Unknown or duplicate design value " + values);
	}
}
export function design({ suite = "custom", models = waveModels, seed = suite==="VERIFY"?20261220:20261219, tasks, matrix, repeats, planTrigger } = {}) {
	if (suite === "all") return phases.flatMap(p => design({ suite: p, models, seed }));
	if (![...phases,...releaseSuites].includes(suite) && suite !== "custom") throw Error("Unknown experiment suite " + suite);
	validate(models);
	const blocks = [], rows = williams(seed);
	let full = 0;
	function add(topic, projects, times, allocation, { stages, track = "natural" } = {}) {
		if (!Number.isSafeInteger(times) || times < 1 || times > 1000) throw Error("Invalid repetitions");
		validate(projects, mainTasks.concat(probes, suite === "VERIFY" ? ["V1"] : []));
		for (let repeat = 1; repeat <= times; ++repeat) {
			for (let pass = 0; pass < models.length; pass++) for (let p = 0; p < projects.length; ++p) {
				const task = projects[(p + repeat - 1) % projects.length];
				const model = models[(p + pass + repeat - 1) % models.length];
				const id = [suite, topic, task, model, repeat].join(":");
				const variants = allocation(repeat).map(v => typeof v === "string" ? variant(v) : v);
				validate(variants.map(v => v.label));
				const row = variants.length === 10 ? full++ % 10 : null;
				const order = row === null ? [] : rows[row];
				if (row !== null) variants.sort((a, b) => order.indexOf(a.arm) - order.indexOf(b.arm));
				else {
					const shift = releaseSuites.includes(suite)
						? (blocks.length + hashSeed(seed + "/" + suite)) % variants.length
						: (p + pass + repeat - 1) % variants.length;
					variants.push(...variants.splice(0, shift));
				}
				blocks.push({ id, suite, wave: 1, topic, task, model, repeat, row, track, seed: hashSeed(seed + "/" + id),
					stages: stages ?? (stageCount(task) === 4 ? four : [1]), variants, ...budget(task) });
			}
		}
	}
	if (suite === "C3-D") add("C3-v2", ["C3"], 5, () => ["N", "C", "H000", "H111"]);
	if (suite === "VERIFY") add("candidate", [...probes, "V1"], 5, () => ["N", "C",
		{arm:"H111",label:"H111-current"},{arm:"H111",label:"H111-next"}]);
	if (suite === "P0") add("soak", ["C3"], 1, () => pair);
	if (suite === "P1") add("pilot", pilots, 3, () => pair);
	if (suite === "P3-W1") add("primary", mainTasks, 5, r => r <= 3 ? arms : ["N", "C", "H111"]);
	if (suite === "P3-R") for (const s of four.slice(1)) add("reset-" + s, ["C3"], 3, () => pair, { stages: [s], track: "reset" });
	if (suite === "K") add("probes", probes, 3, () => ["N", "H000", "H111"]);
	if (suite === "P4") {
		add("strategy", ["K3"], 5, () => [{ arm: "N", label: "N-text", intervention: "请先写出文字计划，再按计划实现并验证。" },
			...["keep", "compact", "execute"].map(approval => ({ arm: "H111", label: "H111-" + approval, approval, planTrigger: "slash" }))]);
		add("isolation", ["K4"], 5, () => ["shared", "worktree"].map(childIsolation => ({ arm: "H111", label: "H111-" + childIsolation,
			childIsolation, intervention: "请使用 task 将三个模块分配给有写权限的子代理同时实现，使用 " + (childIsolation === "shared" ? "共享目录（省略 isolation 参数）" : "worktree 隔离") + "，最后统一集成。" })));
		add("background", ["K2"], 5, () => [{ arm: "H110", label: "H110-bash", intervention: "请用普通 bash 启动服务完成联调并关闭服务。" },
			{ arm: "H111", label: "H111-job", intervention: "请用 bash_task 启动服务完成联调并关闭服务。" }]);
		add("64k", ["C3"], 5, () => pair.map(arm => ({ arm, label: arm + "-64k", contextWindow: 65536 })), { stages: [1] });
		add("forced-plan", pilots, 3, () => [{ arm: "H111", label: "H111-F", planTrigger: "slash" }]);
	}
	if (suite === "custom") {
		const labels = (matrix ?? pair).map(v => armAliases[v] ?? v);
		validate(labels, arms.concat(["C+Ask", "C+Todo"]));
		add("custom", (tasks ?? ["K1", "K2", "K3"]).map(t => aliases[t] ?? t), repeats ?? 1,
			() => labels.map(arm => ({ ...variant(arm), ...(planTrigger && arm[1] === "1" && { planTrigger }) })));
	}
	return blocks;
}
export function size(blocks) {
	return blocks.reduce((a, b) => {
		const n = b.variants.length * b.stages.length;
		return { runs: a.runs + b.variants.length, stages: a.stages + n, requests: a.requests + n * b.requests };
	}, { runs: 0, stages: 0, requests: 0 });
}
