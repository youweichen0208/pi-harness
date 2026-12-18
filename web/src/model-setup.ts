import type { ClientMessage } from "../../server/protocol.js";

export type ModelRequest = Extract<ClientMessage, { type: "pi_configure_model" }>;
export type ModelApi = ModelRequest["api"];
export type ServiceTemplate = "custom" | "bailian" | "official";

/** A pasted column or comma-separated list. Keep provider paths, case and order intact. */
export function modelIdList(rows: string[]) {
	return [...new Set(rows.flatMap(row => row.split(/[,，\r\n\t]/)).map(id => id.trim()).filter(Boolean))];
}

export const MODEL_PROTOCOLS = {
	"anthropic-messages": { title: "Anthropic", detail: "Messages", suffix: "/v1/messages", id: "anthropic" },
	"openai-completions": { title: "OpenAI", detail: "Chat Completions", suffix: "/chat/completions", id: "openai" },
	"openai-responses": { title: "OpenAI", detail: "Responses", suffix: "/responses", id: "responses" },
} as const satisfies Record<ModelApi, { title: string; detail: string; suffix: string; id: string }>;

/** Keep separate provider ids. Pi binds a provider's credentials to one API and endpoint. */
export function modelTemplate(preset: ServiceTemplate, api: ModelApi) {
	const anthropic = api === "anthropic-messages";
	const protocol = MODEL_PROTOCOLS[api];
	switch (preset) {
		case "custom": return { provider: "", baseUrl: "", modelId: "" };
		case "bailian": return {
			provider: "bailian-" + protocol.id,
			baseUrl: "https://dashscope.aliyuncs.com" + (anthropic ? "/apps/anthropic" : "/compatible-mode/v1"),
			modelId: "qwen3.6-plus",
		};
		case "official": return {
			provider: protocol.id + "-api",
			baseUrl: anthropic ? "https://api.anthropic.com" : "https://api.openai.com/v1",
			modelId: "",
		};
	}
}

/** Accept a pasted request URL as well as a base URL, without doubling the SDK route. */
export function modelEndpoint(value: string, api: ModelApi) {
	const base = value.trim().replace(/\/+$/, "");
	if (!/^https?:\/\//i.test(base) || /[\s\\?#]/.test(base) || !URL.canParse(base)) return null;
	const url = new URL(base);
	if (url.username || url.password || url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
	const route = Object.values(MODEL_PROTOCOLS).find(protocol => url.pathname.endsWith(protocol.suffix));
	if (route && route !== MODEL_PROTOCOLS[api]) return null;
	const baseUrl = route ? base.slice(0, -route.suffix.length) : base;
	return { baseUrl, requestUrl: baseUrl + MODEL_PROTOCOLS[api].suffix };
}
