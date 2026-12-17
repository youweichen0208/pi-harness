import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isSeq, parseDocument } from "yaml";
import { writeFileAtomic } from "../private-file.js";
import type { ClientMessage, OmpConfiguredProvider } from "../protocol.js";
import { isRecord } from "./framing.js";

type Request = Extract<ClientMessage, { type: "omp_configure_model" }>;
const conflict = "Choose a new provider name for a different endpoint or API";
const keyRequired = "Enter an API key for a new provider";

export function supportsModelApi(value: unknown): value is Request["api"] {
	return value === "anthropic-messages" || value === "openai-completions" || value === "openai-responses";
}

export function supportsModelEndpoint(value: unknown): value is string {
	if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value) || !URL.canParse(value)) return false;
	const url = new URL(value);
	return !url.username && !url.password && !url.hash && !url.search &&
		(url.protocol === "https:" || url.protocol === "http:" && ["localhost","[::1]","127.0.0.1"].includes(url.hostname));
}

export function validProviderId(value: unknown): value is string {
	return typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value) && !["constructor","prototype"].includes(value);
}

export function validModelId(value: unknown): value is string {
	return typeof value === "string" && !!value.trim() && value.length <= 240 && !/[\x00-\x1f]/.test(value);
}

/** OMP can also use commands and environment variables. Never evaluate or
 * distribute them when sharing or testing a provider from the settings UI. */
export function literalApiKey(value: unknown): value is string {
	return typeof value === "string" && !!value.trim() && value.length <= 8192 &&
		!/[\x00-\x1f\x7f]/.test(value) && !/^[!$]/.test(value.trimStart()) && !/^[A-Z_][A-Z0-9_]*_(KEY|TOKEN|SECRET)$/.test(value);
}

function readProfile(profile: string) {
	const path = join(profile, "models.yml");
	let previous: string | undefined;
	if (existsSync(path)) {
		const stat = statSync(path);
		if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error("Invalid OMP model configuration");
		previous = readFileSync(path, "utf8");
	}
	const doc = parseDocument(previous ?? "providers: {}", { prettyErrors: false });
	if (doc.errors.length) throw Error("Existing models.yml could not be parsed");
	const config: unknown = doc.toJS();
	if (config != null && (!isRecord(config) || config.providers !== undefined && !isRecord(config.providers))) throw Error("Invalid OMP providers");
	const providers = isRecord(config) && isRecord(config.providers) ? config.providers : {};
	return { path, previous, doc, providers };
}

type Profile = ReturnType<typeof readProfile>;

function providerEntry({ providers }: Profile, provider: string) {
	if (!Object.hasOwn(providers, provider)) return;
	const entry = providers[provider];
	if (!isRecord(entry)) throw Error("Invalid OMP provider");
	return entry;
}

/** Host only. Never send a raw provider entry or YAML error to a client. */
export function readOmpProvider(profile: string, provider: string) {
	return providerEntry(readProfile(profile), provider);
}

export function configuredProviders(profile: string): OmpConfiguredProvider[] {
	const catalog: OmpConfiguredProvider[] = [];
	for (const [provider, entry] of Object.entries(readProfile(profile).providers)) {
		if (!validProviderId(provider) || !isRecord(entry)) continue;
		const { baseUrl, api, models, apiKey } = entry;
		if (!supportsModelApi(api) || !supportsModelEndpoint(baseUrl) || !Array.isArray(models)) continue;
		if (typeof apiKey === "string" && apiKey.length >= 8 && baseUrl.includes(apiKey)) continue;
		const modelIds = models.filter(isRecord).map(m => m.id).filter(validModelId);
		catalog.push({ provider, api, baseUrl, modelIds });
	}
	return catalog;
}

function validate(req: Request) {
	const { provider, baseUrl, api, apiKey } = req;
	const ids = req.modelIds ?? [req.modelId];
	if (!validProviderId(provider) || (req.modelIds !== undefined && req.modelId !== undefined) ||
		!Array.isArray(ids) || !ids.length || !ids.every(validModelId) || !supportsModelApi(api) ||
		apiKey !== undefined && !literalApiKey(apiKey)) throw Error("Invalid provider settings");
	if (!supportsModelEndpoint(baseUrl)) throw Error("Use an HTTPS endpoint or a local HTTP endpoint");
	return Array.from(new Set(ids.map(id => id.trim())), id => ({ id, name: id }));
}

function prepare(profile: Profile, req: Request, models: ReturnType<typeof validate>) {
	const { doc, previous, path } = profile;
	const { provider, baseUrl, api, apiKey } = req;
	const existing = providerEntry(profile, provider);
	if (!existing) {
		if (!apiKey) throw Error(keyRequired);
		doc.setIn(["providers", provider], { api, baseUrl, apiKey, models });
	} else {
		if (existing.api !== api || existing.baseUrl !== baseUrl) throw Error(conflict);
		const pathToModels = ["providers", provider, "models"];
		const sequence = doc.getIn(pathToModels);
		if (sequence === undefined) doc.setIn(pathToModels, models);
		else {
			// Append to the sequence itself. Rebuilding as JS objects discards
			// comments, anchors and per-model metadata.
			if (!isSeq(sequence) || !Array.isArray(existing.models)) throw Error("Invalid OMP model list");
			const listed = new Set(existing.models.filter(isRecord).map(m => m.id));
			const additions = models.filter(model => !listed.has(model.id));
			if (!additions.length && (apiKey === undefined || apiKey === existing.apiKey)) return;
			for (const model of additions) sequence.add(doc.createNode(model));
		}
		if (apiKey !== undefined && apiKey !== existing.apiKey) doc.setIn(["providers", provider, "apiKey"], apiKey);
	}
	return { path, previous, content: doc.toString() };
}

type Destinations = { ssh: string; playground: string } & ({ chat: string } | { wiki: string });

/** Resolve paths on the host. Preflight every destination before rotating a
 * key, then replace each file atomically. Never copy another profile's YAML. */
export function configureOmpModel(profile: string, req: Request, destinations?: Destinations) {
	const models = validate(req);
	const primary = readProfile(profile);
	const changes = [prepare(primary, req, models)];
	if (destinations) {
		const previousKey = providerEntry(primary, req.provider)?.apiKey;
		const apiKey = req.apiKey ?? previousKey;
		if (!literalApiKey(apiKey)) throw Error(keyRequired);
		for (const [name, path] of Object.entries(destinations)) {
			const target = readProfile(path);
			const local = providerEntry(target, req.provider);
			// Playground already projects the live Chat catalog. Creating a
			// dedicated override would break its follow-current-model behavior.
			if (name === "playground" && !local) continue;
			// Wiki may add models, but cannot replace a Chat credential. Only
			// the origin's own key can ever be reused for a blank input.
			if (local && local.apiKey !== apiKey && (name === "chat" || local.apiKey !== previousKey)) throw Error(conflict);
			changes.push(prepare(target, { ...req, apiKey }, models));
		}
	}
	const applied = [];
	try {
		for (const change of changes) {
			if (!change) continue;
			writeFileAtomic(change.path, change.content);
			applied.push(change);
		}
	} catch {
		for (const { previous, path } of applied.reverse()) {
			try {
				if (previous === undefined) unlinkSync(path);
				else writeFileAtomic(path, previous);
			} catch { /* Attempt to restore each remaining profile as well. */ }
		}
		throw Error("Could not save OMP models");
	}
	return models.length;
}
