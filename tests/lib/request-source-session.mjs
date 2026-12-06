import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { sessionRequestHistory } from "../../dist/server/session-request-history.js";
export function addAssistant(sm, text) {
	return sm.appendMessage({ role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
}
export const addUser = (sm, text) => sm.appendMessage({ role: "user", content: text, timestamp: Date.now() });
export async function requestSession(root, config, options = {}) {
	const cwd = join(root, "work"), agentDir = join(root, "agent"), sessions = join(root, "sessions");
	for (const dir of [cwd, agentDir, sessions]) mkdirSync(dir, { recursive: true });
	const provider = options.physicalProvider ?? "fixture";
	const profile = options.physicalProvider ? config : {};
	const model = {
		id: config.id ?? "fixture", reasoning: config.reasoning, thinkingLevelMap: config.thinkingLevelMap,
		input: profile.input ?? ["text"], contextWindow: profile.contextWindow ?? 64000, maxTokens: profile.maxTokens ?? 2048,
		cost: profile.cost, compat: config.compat,
	};
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { [provider]: {
		api: config.api ?? "openai-completions", baseUrl: config.baseUrl, apiKey: config.key ?? "fixture",
		headers: config.headers, authHeader: config.authHeader, compat: config.providerCompat, models: [model],
	} } }), { mode: 0o600 });
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"), modelsStorePath: join(agentDir, "store.json"), allowModelNetwork: false, refreshOnCreate: false });
	const settings = SettingsManager.inMemory({ compaction: { enabled: false, reserveTokens: 2048, keepRecentTokens: 100 }, retry: { enabled: false, provider: { maxRetries: 0 } }, cacheWarming: "off" });
	const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager: settings,
		resourceLoaderOptions: { noExtensions: true, noSkills: true, additionalSkillPaths: options.skillPaths, noPromptTemplates: true, noContextFiles: true, appendSystemPrompt: [], extensionFactories: [...(options.baseline ? [] : [{ name: "request-history", factory: sessionRequestHistory }]), ...(options.factories ?? [])] } });
	const sm = options.manager ?? SessionManager.create(cwd, sessions);
	const { session } = await createAgentSessionFromServices({ services, sessionManager: sm, model: runtime.getModel(provider, model.id), tools: options.tools ?? ["session_request_history"], customTools: options.customTools });
	await session.bindExtensions({ mode: "rpc" });
	return { session, sm, cwd, settings };
}
