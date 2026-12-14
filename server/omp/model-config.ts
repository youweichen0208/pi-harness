import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isSeq, parseDocument } from "yaml";
import { writeFileAtomic } from "../private-file.js";
import type { ClientMessage } from "../protocol.js";
import { isRecord } from "./framing.js";

type Request = Extract<ClientMessage, { type: "omp_configure_model" }>;

/** Only the active trusted host resolves the profile path. Browser responses never contain credentials. */
export function configureOmpModel(profile: string, req: Request) {
	const { provider, modelId, baseUrl, api, apiKey } = req;
	if (typeof provider !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(provider) || ["constructor","prototype"].includes(provider) ||
		typeof modelId !== "string" || !modelId.trim() || modelId.length > 240 || /[\x00-\x1f]/.test(modelId) ||
		!["anthropic-messages","openai-completions","openai-responses"].includes(api) ||
		apiKey !== undefined && (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 8192 || /[\r\n]/.test(apiKey) || apiKey.startsWith("!"))) throw Error("Invalid provider settings");
	const url = new URL(baseUrl);
	if (url.username || url.password || url.hash || url.search || url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost","[::1]","127.0.0.1"].includes(url.hostname))) throw Error("Use an HTTPS endpoint or a local HTTP endpoint");
	const path = join(profile, "models.yml");
	const doc = parseDocument(existsSync(path) ? readFileSync(path, "utf8") : "providers: {}");
	if (doc.errors.length) throw Error("Existing models.yml could not be parsed");
	const providers = doc.toJS()?.providers;
	if (providers !== undefined && !isRecord(providers)) throw Error("Invalid OMP providers");
	const existing = providers?.[provider];
	const model = { id: modelId, name: modelId };
	if (existing === undefined) {
		if (!apiKey) throw Error("Enter an API key for a new provider");
		doc.setIn(["providers", provider], { api, baseUrl, apiKey, models: [model] });
	} else {
		if (!isRecord(existing) || existing.api !== api || existing.baseUrl !== baseUrl) throw Error("Choose a new provider name for a different endpoint or API");
		const pathToModels = ["providers", provider, "models"];
		const sequence = doc.getIn(pathToModels);
		if (sequence === undefined) doc.setIn(pathToModels, [model]);
		else {
			// Append to the YAML sequence itself. Rebuilding it as JS objects
			// discards comments, anchors and model-specific formatting.
			if (!isSeq(sequence) || !Array.isArray(existing.models)) throw Error("Invalid OMP model list");
			const listed = existing.models.some(m => isRecord(m) && m.id === modelId);
			// Keep the file byte-for-byte intact when neither the native
			// catalog nor the provider credential needs a change.
			if (listed && (apiKey === undefined || apiKey === existing.apiKey)) return;
			if (!listed) sequence.add(doc.createNode(model));
		}
		// An omitted key preserves OMP's existing credential source.
		if (apiKey !== undefined && apiKey !== existing.apiKey) doc.setIn(["providers", provider, "apiKey"], apiKey);
	}
	writeFileAtomic(path, doc.toString());
}
