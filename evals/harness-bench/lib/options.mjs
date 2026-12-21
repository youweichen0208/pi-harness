import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { arms, design, phases, releaseSuites, size } from "./design.mjs";
import { waveModels } from "./gateway.mjs";

const booleans = ["help", "live", "dry-run", "auth-stdin", "plan", "prepare", "prepare-candidate", "calibrate", "parity", "mapping-probe",
	"recall-probe", "capacity", "gates", "p0", "freeze", "analyze", "allow-updated-verifier", "local-full", "calibrate-local", "paused"];
const strings = ["gateway-models", "suite", "wave", "matrix", "arms", "tasks", "repeats", "seed", "concurrency", "upstream-concurrency",
	"global-request-budget", "max-requests", "timeout-sec", "min-interval-ms", "context-window", "reserve-tokens",
	"keep-recent-tokens", "resume", "progress", "reanalyze", "rescore", "out", "model", "models", "thinking", "plan-trigger",
	"light-model", "anthropic-base-url", "anthropic-auth-env", "auth-style", "evidence", "approval", "pilot", "mapping", "recall-max-tokens", "timing-study", "release-report", "study", "notes", "baseline", "candidate-build", "compare-releases", "against", "report-dir"];
const commands = ["help", "plan", "prepare", "prepare-candidate", "calibrate", "parity", "mapping-probe", "recall-probe", "capacity", "gates",
	"p0", "freeze", "analyze", "resume", "progress", "reanalyze", "rescore", "timing-study", "release-report", "compare-releases", "local-full", "calibrate-local"];
const csv = s => s?.split(",").map(x => x.trim());
function integer(value, name, min = 1, max = Number.MAX_SAFE_INTEGER) {
	if (value === undefined) return;
	const n = Number(value);
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw Error("Invalid --" + name);
	return n;
}
export function parseCli(argv) {
	const { values: v } = parseArgs({ args: argv, strict: true, options: Object.fromEntries([
		...booleans.map(k => [k, { type: "boolean", ...(k === "help" && { short: "h" }) }]),
		...strings.map(k => [k, { type: "string", multiple: k === "models" || k === "model" }]),
	]) });
	const ops = commands.filter(k => v[k] !== undefined);
	if (ops.length > 1 || v.live && v["dry-run"] || v.matrix && v.arms) throw Error("Conflicting options");
	const action = ops[0] ?? "run";
	if (action==="local-full") {
		const accepted=[action,"live","evidence","out","report-dir","auth-stdin","anthropic-base-url","anthropic-auth-env","auth-style","gateway-models"];
		if (!v.live || !v.evidence || !v.out || !v["report-dir"] || Object.keys(v).some(k=>!accepted.includes(k))) {
			throw Error("Expected --local-full --live --evidence DIR --out DIR --report-dir DIR and gateway settings");
		}
	} else if (v["report-dir"]!==undefined) throw Error("--report-dir requires --local-full");
	if (action==="calibrate-local" && Object.keys(v).some(k=>![action,"out"].includes(k))) throw Error("Expected --calibrate-local [--out DIR]");
	if(action==="progress" && (!v.progress || Object.keys(v).length!==1)) throw Error("Expected --progress DIR");
	if(v.against!==undefined && action!=="compare-releases") throw Error("--against requires --compare-releases");
	if(action==="compare-releases" && (!v[action] || !v.against || Object.keys(v).some(k=>![action,"against","out"].includes(k)))) {
		throw Error("Expected --compare-releases PREVIOUS --against CURRENT [--out DIR]");
	}
	if(action==="prepare-candidate" && Object.keys(v).some(k=>![action,"out"].includes(k))) throw Error("Expected --prepare-candidate [--out DIR]");
	if (v.paused && !["timing-study","release-report"].includes(action)) throw Error("--paused requires an offline timing or release report");
	if (action==="release-report" && (!v[action] || Object.keys(v).some(k=>![action,"study","out","notes","paused"].includes(k)))) {
		throw Error("Expected --release-report DIR [--study DIR] [--out DIR]");
	}
	if ((v.study!==undefined || v.notes!==undefined) && action!=="release-report") throw Error("--study and --notes require --release-report");
	if (action==="timing-study" && (!v[action] || !v.evidence || Object.keys(v).some(k=>![action,"evidence","out","paused"].includes(k)))) {
		throw Error("Expected --timing-study DIR --evidence DIR [--out DIR]");
	}
	if (v["recall-max-tokens"]!==undefined && action!=="recall-probe") throw Error("--recall-max-tokens is only for recall probes");
	if (action==="mapping-probe" && (v.model || v.models || v.tasks)) throw Error("Mapping requires all three models and no task");
	if (["resume", "rescore", "reanalyze"].includes(action)) {
		const allowed = action === "resume" ? ["auth-stdin", "anthropic-auth-env", "anthropic-base-url", "gateway-models"] :
			action === "rescore" ? ["out", "allow-updated-verifier", ...(v["allow-updated-verifier"]?["evidence"]:[])] : ["out", "approval"];
		for (const k of Object.keys(v)) if (k !== action && !allowed.includes(k)) throw Error("Cannot override --" + k + " during " + action);
	}
	const suite = v.suite ?? "custom";
	const release = releaseSuites.includes(suite);
	if (v.baseline && !(suite==="VERIFY" && action==="run" && v.live)) throw Error("--baseline requires live VERIFY");
	if (v["candidate-build"] && !(suite==="VERIFY" && action==="run")) throw Error("--candidate-build requires VERIFY");
	if (suite==="VERIFY" && action==="run" && v.live && (!v["candidate-build"] || !v.baseline || !v.evidence)) {
		throw Error("VERIFY needs --candidate-build, --baseline C3-D and --evidence");
	}
	if (release && (v.seed !== undefined || v["global-request-budget"] !== undefined)) throw Error("Fixed release sample, seed and budget");
	if (suite !== "custom" && ![...phases, ...releaseSuites, "all"].includes(suite)) throw Error("Unknown suite");
	if (v.wave !== undefined && v.wave !== "1") throw Error("Only Wave 1 is enabled");
	if (suite === "all" && action !== "plan") throw Error("Use --plan --suite all. Execute each phase separately");
	if (suite !== "custom") {
		for (const k of ["matrix", "arms", "tasks", "repeats", "model", "models", "max-requests", "timeout-sec", "plan-trigger",
			"light-model", "context-window", "reserve-tokens", "keep-recent-tokens"]) {
			if (v[k] !== undefined) throw Error("Frozen suite cannot override --" + k);
		}
	}
	const mode = v.live ? "live" : "dry-run";
	if (["mapping-probe", "recall-probe", "capacity"].includes(action) && !v.live) throw Error("This operation requires --live");
	if (v.thinking && v.thinking !== "high") throw Error("Wave 1 uses high thinking");
	if (v["plan-trigger"] && !["natural", "slash"].includes(v["plan-trigger"])) throw Error("Invalid plan trigger");
	if (v["auth-style"] && !["bearer", "x-api-key"].includes(v["auth-style"])) throw Error("Invalid auth style");
	if (v["gateway-models"] !== undefined && (!["original","plain"].includes(v["gateway-models"]) ||
		!(action === "resume" || v.live && ["run","mapping-probe","recall-probe","capacity","local-full"].includes(action)))) {
		throw Error("Expected --gateway-models original|plain on a live gateway operation");
	}
	const authEnv = v["anthropic-auth-env"] ?? "ANTHROPIC_AUTH_TOKEN";
	if (!/^[A-Za-z_]\w*$/.test(authEnv)) throw Error("Expected the name of an environment variable");
	const explicit = [...(v.model ?? []), ...(v.models ?? [])].flatMap(csv);
	const models = explicit.length ? explicit : suite === "custom" && !v.live && action !== "parity" ? ["dry-run-model"] : waveModels;
	if (models.some(m => !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/.test(m) || v.live && !waveModels.includes(m))) throw Error("Unsupported model");
	if (v["light-model"] && models.some(m => m !== v["light-model"])) throw Error("Every agent must use the same model");
	const matrix = v.matrix === "full" ? arms : csv(v.matrix ?? v.arms);
	if (v.live && matrix?.some(x => x.startsWith("C+"))) throw Error("C+Ask and C+Todo require separate authorization");
	const num = (k, min, max) => integer(v[k], k, min, max);
	const contextWindow = num("context-window") ?? 262144;
	const reserveTokens = num("reserve-tokens") ?? 16384;
	const keepRecentTokens = num("keep-recent-tokens") ?? 20000;
	if (reserveTokens + keepRecentTokens >= contextWindow) throw Error("Context too small for reserved and recent tokens");
	const path = k => v[k] ? resolve(v[k]) : undefined;
	const timeout = num("timeout-sec", 1, 86400);
	const concurrency = num("concurrency", 1, release ? 6 : 4) ?? (release || action==="local-full" ? 6 : 2);
	const upstreamConcurrency = num("upstream-concurrency", 1, 16) ?? 8;
	if (suite !== "custom" && v.live && (concurrency < 2 || upstreamConcurrency < 8)) throw Error("Formal runs require 2–4 containers and 8–16 upstream slots");
	return {
		action, mode, suite, wave: 1, matrix, models, tasks: csv(v.tasks), repeats: num("repeats", 1, 1000),
		seed: num("seed", 0) ?? (suite === "VERIFY" ? 20261220 : 20261219), planTrigger: v["plan-trigger"], authStyle: v["auth-style"] ?? "bearer",
		authStdin: !!v["auth-stdin"], authEnv, baseUrl: v["anthropic-base-url"], gatewayModels: v["gateway-models"] ?? "original", concurrency, upstreamConcurrency,
		globalBudget: num("global-request-budget"), maxRequests: num("max-requests"), timeoutMs: timeout && timeout * 1000,
		recallMaxTokens: num("recall-max-tokens",16385,65536) ?? 24576,
		minIntervalMs: num("min-interval-ms", 0, 3600000) ?? 0, contextWindow, reserveTokens, keepRecentTokens,
		out: path("out"), reportDir:path("report-dir"), study:path("study"), notes:path("notes"), baseline:path("baseline"), candidateBuild:path("candidate-build"), evidence: path("evidence"), approval: path("approval"), pilot: path("pilot"), mapping: path("mapping"),
		source: typeof v[action] === "string" ? path(action) : undefined, against:path("against"), allowUpdatedVerifier: !!v["allow-updated-verifier"],paused:!!v.paused,
	};
}
export function planned(options) {
	const blocks = design(options);
	const counts = size(blocks);
	const phases = [...new Set(blocks.map(b => b.suite))].map(suite => ({
		suite, ...size(blocks.filter(b => b.suite === suite)),
	}));
	return { blocks, ...counts, phases, budget: options.globalBudget ?? counts.requests };
}
