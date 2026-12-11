import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { parse } from "yaml";

/** Evaluation pins a single explicitly selected YAML provider and never executes credential commands. */
export async function resolveOmpModel(selection, baseDir) {
	const dir = selection.agentDir ? resolve(baseDir, selection.agentDir) : join(process.env.PI_WEB_OMP_HOME || homedir(), ".omp", "agent");
	const providers = parse(await readFile(join(dir, "models.yml"), "utf8"))?.providers;
	const provider = providers?.[selection.provider], model = provider?.models?.find(m => m.id === selection.id);
	if (!model) throw Error("Select an OMP provider and model from models.yml");
	const api = model.api ?? provider.api;
	if (!["openai-completions","openai-responses","anthropic-messages"].includes(api)) throw Error("Unsupported evaluation model API");
	const base = new URL(provider.baseUrl);
	if (!["https:","http:"].includes(base.protocol) || base.username || base.password || base.hash || base.search) throw Error("Expected an HTTP(S) model endpoint without embedded credentials");
	const headers = { ...provider.headers, ...model.headers };
	const apiKey = provider.apiKey;
	if (typeof apiKey !== "string" || !apiKey || [apiKey, ...Object.values(headers)].some(value => typeof value !== "string" || value.startsWith("!") || value.includes("sk-ant-oat"))) throw Error("Evaluation requires an explicit API-key provider");
	return { fromOmp: true, provider: selection.provider, id: model.id, api, baseUrl: base.href.replace(/\/$/, ""), apiKey, headers,
		input: model.input, reasoning: model.reasoning, compat: model.compat, thinkingLevel: selection.thinkingLevel,
		maxTokens: selection.maxTokens ?? Math.min(model.maxTokens ?? 4096, 4096), contextWindow: selection.contextWindow ?? model.contextWindow };
}
