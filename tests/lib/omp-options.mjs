import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

export function requestLimit(max) {
	if (!/^[1-9]\d?$/.test(max) || Number(max) > 60) throw Error("--max-requests must be an integer from 1 to 60");
	return Number(max);
}

// Only invoked after the explicit live flag and budget have been validated.
export async function claudeModel() {
	let settings;
	try {
		settings = JSON.parse(await readFile(join(homedir(), ".claude", "settings.json"), "utf8"));
	} catch {
		// JSON.parse may include the invalid line and adjacent secrets in its message.
		throw Error("Unable to read or parse Claude settings");
	}
	const primary = settings?.model ?? settings?.env?.ANTHROPIC_MODEL;
	const model = typeof primary === "string" && primary.trim().replace(/\[1m\]$/i, "");
	const apiKey = settings?.env?.ANTHROPIC_AUTH_TOKEN || settings?.env?.ANTHROPIC_API_KEY;
	const baseUrl = settings?.env?.ANTHROPIC_BASE_URL;
	if (!model || typeof apiKey !== "string" || !apiKey.trim() || typeof baseUrl !== "string" || !URL.canParse(baseUrl) || new URL(baseUrl).protocol !== "https:") {
		throw Error("Missing Claude model, credential or HTTPS endpoint");
	}
	return { model, apiKey, baseUrl };
}

const modelRef = /^[a-z0-9][a-z0-9_-]{0,63}\/[a-z0-9][a-z0-9._-]{0,239}$/i;

// Read the selected custom model only. Never start the user's OMP profile or
// copy provider headers, command-based credentials, tools or extensions.
export async function ompModel(selector, home = process.env.PI_WEB_OMP_HOME || homedir()) {
	const { parse } = await import("yaml");
	const read = async name => parse(await readFile(join(home, ".omp", "agent", name + ".yml"), "utf8"), { prettyErrors: false });
	let ref, providers;
	try {
		ref = selector === "default" ? (await read("config"))?.modelRoles?.default?.replace(/:[a-z0-9_-]+$/i, "") : selector;
		providers = (await read("models"))?.providers;
	} catch {
		throw Error("Unable to read or parse OMP model settings");
	}
	if (typeof ref !== "string" || !modelRef.test(ref)) throw Error("Expected an OMP provider/model identifier");
	const [provider, model] = ref.split("/");
	const config = providers && Object.hasOwn(providers, provider) && providers[provider];
	const item = Array.isArray(config?.models) && config.models.find(m => m?.id === model);
	const { baseUrl, apiKey } = config || {};
	const url = typeof baseUrl === "string" && URL.canParse(baseUrl) && new URL(baseUrl);
	if (!item || config.api !== "anthropic-messages" || typeof apiKey !== "string" || !apiKey.trim() ||
		apiKey.trimStart().startsWith("!") || /[\r\n]/.test(apiKey) || !url || url.protocol !== "https:" ||
		url.username || url.password || url.search || url.hash) {
		throw Error("Expected an OMP Anthropic model, direct credential and HTTPS endpoint");
	}
	return { provider, model, apiKey, baseUrl, reasoning: item.reasoning === true,
		...(Array.isArray(item.input) && item.input.includes("image") && { vision: true }),
		...(Number.isSafeInteger(item.maxTokens) && item.maxTokens > 0 && { maxTokens: item.maxTokens }),
		...(Number.isSafeInteger(item.contextWindow) && { contextWindow: item.contextWindow }) };
}

export async function liveCredentials({ ompModel: selector, switchTo, names }, home) {
	const main = selector ? await ompModel(selector, home) : await claudeModel();
	if (names.includes("vision") && !main.vision) throw Error("An OMP model with declared image input is required");
	if (names.some(n => n === "million" || n === "auto-compact") && !(main.contextWindow >= 1_000_000)) throw Error("A declared 1M OMP context window is required");
	if (switchTo) {
		const peer = await ompModel(switchTo, home);
		if (peer.provider !== main.provider || peer.model === main.model || peer.baseUrl !== main.baseUrl || peer.apiKey !== main.apiKey)
			throw Error("--switch-to requires a different model on the same provider and endpoint");
		main.peer = { model: peer.model, reasoning: peer.reasoning };
	}
	return main;
}

export const advanced = ["files", "task", "bash", "eval", "mcp", "skill", "extension", "goal", "queue", "compact", "handoff", "tree", "wiki-write", "ssh", "playground", "ast", "lsp", "rules", "memory"];
export const liveBrowserCases = ["plan-ui", "goal-ui", "subagents-ui", "diagnostics-ui", "background-ui"];

export function selection(args, live) {
	const { values } = parseArgs({ args, options: {
		...(live ? { "claude-settings": { type: "boolean" }, "omp-model": { type: "string" }, "switch-to": { type: "string" }, "min-interval-ms": { type: "string" } }
			: { "fixture-model": { type: "string" } }),
		"max-requests": { type: "string" }, "target-input": { type: "string" }, suite: { type: "string" }, scenario: { type: "string" },
		wiki: { type: "boolean" }, browser: { type: "boolean" }, report: { type: "string" },
	} });
	const ompModel = values["omp-model"];
	if (live && !!values["claude-settings"] === (ompModel !== undefined)) throw Error("Select exactly one of --claude-settings or --omp-model to authorize a live model request");
	if (ompModel !== undefined && ompModel !== "default" && !modelRef.test(ompModel)) throw Error("Use --omp-model=default or --omp-model=provider/model");
	const { suite, scenario, wiki } = values;
	if ([suite, scenario, wiki].filter(v => v !== undefined).length > 1) throw Error("Choose only one of --suite, --scenario, --wiki");
	if (suite !== undefined && suite !== "advanced") throw Error("Use --suite=advanced");
	const names = scenario !== undefined ? scenario.split(",") : wiki ? ["wiki"] : suite || !live ? advanced : ["chat"];
	const switchTo = values["switch-to"];
	if (live && (names.includes("switch") || names.includes("fallback") || switchTo !== undefined) &&
		(names.length !== 1 || !["switch", "fallback"].includes(names[0]) || !ompModel || !modelRef.test(switchTo ?? "")))
		throw Error("Use --scenario=switch or --scenario=fallback alone with --omp-model and --switch-to=provider/model");
	if (live && !ompModel && names.some(n => ["million", "vision", "auto-compact"].includes(n))) throw Error("Choose --omp-model for vision, million or auto-compact");
	const requiresBrowser = names.some(n => liveBrowserCases.includes(n));
	if (live && requiresBrowser && !ompModel) throw Error("Choose --omp-model for the live UI scenarios");
	if (names.some(n => !["chat", "wiki", "vision", "million", "auto-compact", "switch", "fallback", "soak", "reconnect", "long", "parallel", "operator", "topics", "task-control", ...(live ? liveBrowserCases : ["auto-compact-off"]), ...advanced].includes(n)) || new Set(names).size !== names.length) throw Error("Unknown or duplicate --scenario");
	const target = values["target-input"];
	if (target !== undefined && (!names.includes("million") || !/^\d{6}$/.test(target) || Number(target) < 960000 || Number(target) > 995000))
		throw Error("--target-input requires scenario million and an integer from 960000 to 995000");
	const soak = names.includes("soak");
	if (soak && (names.length !== 1 || values["max-requests"] !== "110" || live && !ompModel))
		throw Error("Use --scenario=soak alone with --max-requests=110 and an explicit --omp-model for live runs");
	const maxRequests = soak ? 110 : requestLimit(values["max-requests"] ?? (names.length === 1 ? "10" : "60"));
	const interval = values["min-interval-ms"] ?? "0";
	if (!/^(0|[1-9]\d{0,5})$/.test(interval) || Number(interval) > 120000) throw Error("--min-interval-ms must be an integer from 0 to 120000");
	const fixtureModel = values["fixture-model"];
	if (fixtureModel !== undefined && !["deepseek-v4.1-flash", "qwen3.8-max", "qwen4-max"].includes(fixtureModel)) throw Error("Unknown --fixture-model");
	return { names, maxRequests, minIntervalMs: Number(interval), browser: values.browser || requiresBrowser || live && suite === "advanced", report: values.report, fixtureModel, ompModel, switchTo,
		targetInput: target === undefined ? undefined : Number(target) };
}
