import { join } from "node:path";
import { mkdirSync, statSync } from "node:fs";
import { getAgentDir, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { describeError, type Selection } from "./ipc.js";
import { projectModel } from "./presentation.js";
import { piPath, piProfile } from "./storage-path.js";

export interface ChatModelSource {
	profile: string;
	provider: string;
	id: string;
	available?: readonly { provider: string; id: string; name: string }[];
}

export function modelRevision(profile = getAgentDir()) {
	return ["models.json", "auth.json"].map(file => {
		const record = statSync(piPath(join(profile, file)), { bigint: true, throwIfNoEntry: false });
		return record ? [record.ino, record.ctimeNs, record.mtimeNs, record.size].join("-") : "";
	}).join("/");
}
const revisions = new WeakMap<ModelRuntime, string>();
const profiles = new Map<string, Promise<ModelRuntime>>();

/** Ordinary agents and this host use the SDK's credential locks. All
 * restricted workers share this host instance, never a copied auth file. */
export function sharedModels(agentDir = getAgentDir()) {
	const profile = piProfile(agentDir);
	const current = profiles.get(profile);
	if (current) return current;
	mkdirSync(profile, { recursive: true, mode: 0o700 });
	const revision = modelRevision(profile);
	const promise = ModelRuntime.create({
		authPath: piPath(join(profile, "auth.json")),
		modelsPath: piPath(join(profile, "models.json")),
		allowModelNetwork: false,
	}).then(runtime => { revisions.set(runtime, revision); return runtime; }).catch(error => { profiles.delete(profile); throw error; });
	profiles.set(profile, promise);
	return promise;
}

export async function closeModels() {
	await Promise.allSettled([...profiles.values()].map(async runtime => (await runtime).settleCredentialWrites()));
	profiles.clear();
}

export async function loadModelRuntime(profile: string) {
	const registry = await sharedModels(profile);
	const revision = modelRevision(profile);
	if (revisions.get(registry) !== revision) {
		await registry.refresh({ allowNetwork: false });
		revisions.set(registry, revision);
	}
	return registry;
}

export async function loadModels(cwd: string, selection?: Selection, refresh = false) {
	const profile = piProfile(getAgentDir(), cwd);
	const registry = refresh ? await sharedModels(profile) : await loadModelRuntime(profile);
	if (refresh) {
		await registry.refresh({ allowNetwork: false });
		revisions.set(registry, modelRevision(profile));
	}
	const available = await registry.getAvailable();
	const models = available.flatMap(item => {
		const model = projectModel(item);
		return model ? [{ ...model, thinking: getSupportedThinkingLevels(item) }] : [];
	});
	const settings = SettingsManager.create(cwd, profile);
	const provider = selection?.provider ?? settings.getDefaultProvider();
	const modelId = selection?.modelId ?? settings.getDefaultModel();
	const model = models.find(m => m.provider === provider && m.id === modelId) ?? models[0];
	const accounts = registry.getProviders().filter(item => item.auth.oauth || registry.hasConfiguredAuth(item.id)).map(item => ({
		provider: item.id, name: item.name, loggedIn: registry.hasConfiguredAuth(item.id), enabled: !!item.auth.oauth,
	}));
	const rawError = registry.getError();
	const error = rawError ? describeError(rawError) : undefined;
	return { profile, models, accounts, model, level: selection?.thinkingLevel ?? settings.getDefaultThinkingLevel(), error };
}
