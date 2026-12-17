import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import lockfile from "proper-lockfile";
import { writeFileAtomic } from "../private-file.js";
import type { ClientMessage, OmpConfiguredProvider } from "../protocol.js";
import { isRecord } from "./presentation.js";
import { piPath } from "./session-file.js";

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

/** Pi can also use commands and environment variables. Never evaluate or
 * distribute them when sharing or testing a provider from the settings UI. */
export function literalApiKey(value: unknown): value is string {
	return typeof value === "string" && !!value.trim() && value.length <= 8192 &&
		!/[\x00-\x1f\x7f]/.test(value) && !/^[!$]/.test(value.trimStart()) && !/^[A-Z_][A-Z0-9_]*_(KEY|TOKEN|SECRET)$/.test(value);
}

function readProfile(profile: string) {
	const path = piPath(join(profile, "models.json"));
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024)) throw Error("Invalid Pi model configuration");
	const previous = stat ? readFileSync(path, "utf8") : undefined;
	const doc = previous?.replace(/^\uFEFF/, "") ?? '{\n\t"providers": {}\n}\n';
	const errors: ParseError[] = [];
	const config: unknown = parse(doc, errors);
	if (errors.length || !isRecord(config) || config.providers !== undefined && !isRecord(config.providers)) {
		throw Error("Existing models.json could not be parsed");
	}
	return { path, previous, doc, providers: isRecord(config.providers) ? config.providers : {} };
}

type Profile = ReturnType<typeof readProfile>;

function providerEntry({ providers }: Profile, provider: string) {
	if (!Object.hasOwn(providers, provider)) return;
	const entry = providers[provider];
	if (!isRecord(entry)) throw Error("Invalid Pi provider");
	return entry;
}

/** Host only. Never send a raw provider entry or JSON error to a client. */
export function readPiProvider(profile: string, provider: string) {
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

/** Apply targeted edits to preserve unknown Pi fields, comments and other
 * providers. Authorization stays in this profile, including for shared use. */
export async function configurePiModel(profile: string, req: Request) {
	const models = validate(req);
	mkdirSync(piPath(profile), { recursive: true, mode: 0o700 });
	const release = await lockfile.lock(join(profile, "models.json"), { realpath: false });
	try {
		const current = readProfile(profile);
		const existing = providerEntry(current, req.provider);
		const { path, previous } = current;
		let doc = current.doc;
		const set = (keys: (number | string)[], value: unknown) => {
			doc = applyEdits(doc, modify(doc, ["providers", req.provider, ...keys], value, {
				formattingOptions: { insertSpaces: false, tabSize: 4, eol: "\n" },
			}));
		};
		if (!existing) {
			if (!req.apiKey) throw Error(keyRequired);
			set([], { api: req.api, baseUrl: req.baseUrl, apiKey: req.apiKey, models });
		} else {
			if (existing.api !== req.api || existing.baseUrl !== req.baseUrl) throw Error(conflict);
			if (existing.models === undefined) set(["models"], models);
			else {
				if (!Array.isArray(existing.models)) throw Error("Invalid Pi model list");
				const known = new Set(existing.models.filter(isRecord).map(m => m.id));
				for (const model of models) if (!known.has(model.id)) set(["models", -1], model);
			}
			if (req.apiKey !== undefined && req.apiKey !== existing.apiKey) set(["apiKey"], req.apiKey);
		}
		if (doc !== current.doc) {
			if ((existsSync(path) ? readFileSync(path, "utf8") : undefined) !== previous) throw Error("Model configuration changed externally");
			writeFileAtomic(path, doc);
		}
		return models.length;
	} finally { await release(); }
}
