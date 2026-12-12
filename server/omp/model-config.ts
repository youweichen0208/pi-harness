import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { writeFileAtomic } from "../private-file.js";
import type { ClientMessage } from "../protocol.js";
import { isRecord } from "./framing.js";

type Request = Extract<ClientMessage, { type: "omp_configure_model" }>;

/** Only the active trusted host resolves the profile path. Browser responses never contain credentials. */
export function configureOmpModel(profile: string, req: Request) {
	const { provider, modelId, baseUrl, api, apiKey } = req;
	if (typeof provider !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(provider) || ["constructor","prototype"].includes(provider) ||
		typeof modelId !== "string" || !modelId.trim() || modelId.length > 240 || /[\x00-\x1f]/.test(modelId) ||
		!["anthropic-messages","openai-completions","openai-responses"].includes(api) || typeof apiKey !== "string" ||
		!apiKey.trim() || apiKey.length > 8192 || /[\r\n]/.test(apiKey) || apiKey.startsWith("!")) throw Error("Invalid provider settings");
	const url = new URL(baseUrl);
	if (url.username || url.password || url.hash || url.search || url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost","[::1]","127.0.0.1"].includes(url.hostname))) throw Error("Use an HTTPS endpoint or a local HTTP endpoint");
	const path = join(profile, "models.yml");
	const doc = parseDocument(existsSync(path) ? readFileSync(path, "utf8") : "providers: {}");
	if (doc.errors.length) throw Error("Existing models.yml could not be parsed");
	const existing = doc.toJS()?.providers?.[provider];
	if (existing !== undefined && (!isRecord(existing) || existing.api !== api || existing.baseUrl !== baseUrl)) throw Error("Choose a new provider name for a different endpoint or API");
	const models = isRecord(existing) && Array.isArray(existing.models) ? existing.models : [];
	if (!models.some(m => isRecord(m) && m.id === modelId)) doc.setIn(["providers", provider, "models"], [...models, { id: modelId, name: modelId }]);
	doc.setIn(["providers", provider, "api"], api);
	doc.setIn(["providers", provider, "baseUrl"], baseUrl);
	doc.setIn(["providers", provider, "apiKey"], apiKey);
	writeFileAtomic(path, doc.toString());
}
