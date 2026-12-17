import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { isRecord } from "./framing.js";
import { supportsModelApi, supportsModelEndpoint } from "./model-config.js";

/** Captured from the opener's native state, never a browser-supplied profile path. */
export interface ChatModelSource {
	profile: string;
	provider: string;
	id: string;
	available?: readonly { provider: string; id: string; name: string }[];
}

/** Model saves replace the file atomically. A key-only edit also invalidates
 * a live worker even when the public rows have not changed. */
export async function modelRevision(profile: string) {
	try {
		const file = await stat(join(profile, "models.yml"), { bigint: true });
		return [profile, file.ino, file.mtimeNs, file.ctimeNs, file.size].join(":");
	} catch { return ""; }
}

async function readConfig(path: string) {
	const info = await stat(path);
	if (!info.isFile() || info.size > 4 * 1024 * 1024) throw Error("Invalid OMP model configuration");
	const config: unknown = parse(await readFile(path, "utf8"), { prettyErrors: false });
	if (config == null) return {};
	if (!isRecord(config)) throw Error("Invalid OMP model configuration");
	return config;
}

async function defaultRole(profile: string) {
	try {
		const settings = await readConfig(join(profile, "config.yml"));
		const role = isRecord(settings?.modelRoles) && settings.modelRoles.default;
		return typeof role === "string" ? role.replace(/:(off|minimal|low|medium|high|xhigh|auto)$/, "") : undefined;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

/** Only an empty catalog permits a fallback. Preserve broken configurations
 * so that an invalid override never silently changes the target provider. */
export async function hasOwnModel(profile: string) {
	try {
		if (await defaultRole(profile)) return true;
		const config = await readConfig(join(profile, "models.yml"));
		return Object.keys(config).some(key => key !== "providers") ||
			config.providers !== undefined && (!isRecord(config.providers) || Object.keys(config.providers).length > 0);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ENOENT";
	}
}

/** OMP resolves an exact environment variable in apiKey and header values.
 * Only the restricted child gets the selected provider's literals. Never
 * evaluate a command, copy a login database, or import the Chat environment. */
function projectProvider(provider: Record<string, unknown>, model: Record<string, unknown>) {
	const api = model.api ?? provider.api;
	const baseUrl = model.baseUrl ?? provider.baseUrl;
	if (!supportsModelApi(api) || !supportsModelEndpoint(baseUrl)) return;
	const env: NodeJS.ProcessEnv = {};
	const secret = (value: unknown) => {
		if (typeof value !== "string" || !value.trim() || value.length > 8192 || /^[!$]/.test(value.trimStart()) || /[\0\r\n]/.test(value))
			throw Error("Unsupported model credential");
		const key = "PI_HARNESS_MODEL_VALUE_" + Object.keys(env).length;
		env[key] = value;
		return key;
	};
	const headers = (values: unknown) => {
		if (values === undefined) return;
		if (!isRecord(values) || Object.keys(values).length > 64) throw Error("Invalid model headers");
		return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, secret(value)]));
	};
	if (typeof provider.apiKey !== "string" || /^[A-Z_][A-Z0-9_]*_(?:KEY|TOKEN|SECRET)$/.test(provider.apiKey)) return;
	const entry = {
		api, baseUrl, apiKey: secret(provider.apiKey), headers: headers(provider.headers),
		authHeader: typeof provider.authHeader === "boolean" ? provider.authHeader : undefined, compat: provider.compat,
		models: [{
			id: model.id, name: model.name, input: model.input, reasoning: model.reasoning,
			contextWindow: model.contextWindow, maxTokens: model.maxTokens, cost: model.cost,
			thinking: model.thinking, compat: model.compat, headers: headers(model.headers),
		}],
	};
	return { env, entry };
}

async function* configuredModels(profile: string) {
	try {
		const providers = (await readConfig(join(profile, "models.yml"))).providers;
		if (!isRecord(providers)) return;
		for (const [provider, config] of Object.entries(providers)) {
			if (!isRecord(config) || !Array.isArray(config.models) || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(provider) || ["constructor","prototype"].includes(provider)) continue;
			for (const model of config.models) {
				if (!isRecord(model) || typeof model.id !== "string" || !model.id.trim() || /[\x00-\x1f]/.test(model.id)) continue;
				const id = model.id;
				yield { provider, id, name: typeof model.name === "string" ? model.name : id, project: () => projectProvider(config, model) };
			}
		}
	} catch { /* Never expose YAML diagnostics or credential values to the browser. */ }
}

/** Only return public labels. The chosen entry is revalidated at binding time. */
export async function listSharedModels(profile: string, available?: ChatModelSource["available"]) {
	const models: { provider: string; id: string; name: string }[] = [];
	const allowed = available && new Map(available.map(m => [m.provider + "/" + m.id, m.name]));
	const seen = new Set<string>();
	for await (const { provider, id, name, project } of configuredModels(profile)) {
		const ref = provider + "/" + id;
		if (seen.has(ref) || allowed && !allowed.has(ref)) continue;
		seen.add(ref);
		try {
			if (project()) models.push({ provider, id, name: allowed?.get(ref) ?? name });
		} catch { /* A command-backed credential must not hide unrelated API models. */ }
	}
	return models;
}

/** For a standalone window use Chat's configured default. An explicit
 * opener selection must match exactly, including the provider. */
export async function readChatModel(source: ChatModelSource | string) {
	try {
		const profile = typeof source === "string" ? source : source.profile;
		const role = typeof source === "string" ? await defaultRole(profile) : source.provider + "/" + source.id;
		for await (const { provider, id, project } of configuredModels(profile)) {
			const ref = provider + "/" + id;
			if (role && role !== ref) continue;
			const projected = project();
			if (projected) return { ...projected, provider, id, ref };
			return;
		}
	} catch { /* Invalid or unsupported credentials cannot be shared. */ }
}

/** A temporary sibling keeps the assistant's profile available for explicit
 * configuration. Session storage, HOME and tool permissions stay isolated. */
export async function bindChatModel(assistantProfile: string, model: NonNullable<Awaited<ReturnType<typeof readChatModel>>>) {
	const dir = await mkdtemp(join(dirname(assistantProfile), "chat-model-"));
	const close = () => rm(dir, { recursive: true, force: true, maxRetries: 3 });
	try {
		const settings = {
			modelRoles: { default: model.ref }, update: { auto: false }, providers: { cacheWarming: "off" },
			enabledModels: [model.ref], retry: { modelFallback: false }, models: { offline: true },
		};
		await writeFile(join(dir, "models.yml"), JSON.stringify({ providers: { [model.provider]: model.entry } }), { mode: 0o600 });
		await writeFile(join(dir, "config.yml"), JSON.stringify(settings), { mode: 0o600 });
		return { dir, close };
	} catch (error) {
		await close();
		throw error;
	}
}
