import type { ClientMessage, OmpModelEndpoint, OmpModelTestStatus } from "../protocol.js";
import { isRecord } from "./presentation.js";
import { literalApiKey, readPiProvider, supportsModelApi, supportsModelEndpoint, validModelId, validProviderId } from "./model-config.js";

type TestRequest = Extract<ClientMessage, { type: "omp_test_model" }>;
type TestOutcome = { status: OmpModelTestStatus; httpStatus?: number };
type Endpoint = OmpModelEndpoint & { apiKey: string; authHeader?: boolean };
const routes = { "anthropic-messages": "/v1/messages", "openai-completions": "/chat/completions", "openai-responses": "/responses" };
const prompt = "Reply OK.";

function resolveEndpoint(profile: string, { provider, modelId, connection }: TestRequest): Endpoint | undefined {
	if (connection !== undefined && (!isRecord(connection) || !supportsModelApi(connection.api) || !supportsModelEndpoint(connection.baseUrl))) return;
	if (connection?.apiKey !== undefined) {
		if (!literalApiKey(connection.apiKey)) return;
		return { api: connection.api, baseUrl: connection.baseUrl, apiKey: connection.apiKey };
	}
	const saved = readPiProvider(profile, provider);
	if (!saved || !literalApiKey(saved.apiKey) || !supportsModelEndpoint(saved.baseUrl) || !supportsModelApi(saved.api)) return;
	// Never send a stored credential to a client-supplied address. A draft
	// may reuse it only when the saved endpoint and protocol match exactly.
	if (connection && (saved.api !== connection.api || saved.baseUrl !== connection.baseUrl)) return;
	const model = Array.isArray(saved.models) && saved.models.find(m => isRecord(m) && m.id === modelId);
	if (!connection && !model) return;
	// Do not execute header commands, or test a different endpoint from the
	// one the corresponding native model would use.
	if ([saved.headers, model?.headers].some(h => h != null && (!isRecord(h) || Object.keys(h).length)) ||
		model?.baseUrl && model.baseUrl !== saved.baseUrl || model?.api && model.api !== saved.api) return;
	return { api: saved.api, baseUrl: saved.baseUrl, apiKey: saved.apiKey, authHeader: saved.authHeader === true };
}

function payload(api: Endpoint["api"], model: string, host: string) {
	const base = { model, stream: true };
	if (api === "openai-responses") return { ...base, input: prompt, max_output_tokens: 16, store: false };
	const messages = [{ role: "user", content: prompt }];
	if (api === "openai-completions" && host === "api.openai.com") return { ...base, messages, max_completion_tokens: 16 };
	return { ...base, messages, max_tokens: 16 };
}

function validReply(api: Endpoint["api"], value: unknown) {
	if (!isRecord(value) || value.error || value.type === "error") return false;
	if (api === "anthropic-messages") return value.type === "message" && value.role === "assistant" && Array.isArray(value.content);
	if (api === "openai-completions") return Array.isArray(value.choices) && value.choices.some(item =>
		isRecord(item) && (isRecord(item.message) && item.message.role === "assistant" ||
			isRecord(item.delta) && typeof item.finish_reason === "string"));
	const result = value.type === "response.completed" || value.type === "response.incomplete" ? value.response : value;
	return isRecord(result) && !result.error && (result.status === "completed" || result.status === "incomplete") && Array.isArray(result.output);
}

/** A 200 login page or a streamed API error is not a successful model call.
 * Bound the response and discard it locally, including any echoed secrets. */
async function checkResponse(response: Response, api: Endpoint["api"]) {
	if (!response.body) return false;
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = "", size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > 65536) return false;
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
		const events = text.split(/\r?\n/).filter(line => line.startsWith("data:"));
		if (!events.length) return validReply(api, JSON.parse(text));
		let ok = false, messageStarted = false;
		for (const event of events) {
			const data = event.slice(5).trim();
			if (!data || data === "[DONE]") continue;
			const frame: unknown = JSON.parse(data);
			if (!isRecord(frame) || frame.error || frame.type === "error" || frame.type === "response.failed") return false;
			if (api === "anthropic-messages") {
				if (frame.type === "message_start" && validReply(api, frame.message)) messageStarted = true;
				if (frame.type === "message_stop" && messageStarted) ok = true;
			} else if (validReply(api, frame)) ok = true;
		}
		return ok;
	} finally { await reader.cancel().catch(() => {}); }
}

/** Explicit, bounded inference probe. No Pi session, tools, history, retries or profile writes. */
export async function testPiModel(profile: string, req: TestRequest, signal = AbortSignal.timeout(15000)): Promise<TestOutcome> {
	if (!validProviderId(req.provider) || !validModelId(req.modelId)) return { status: "invalid" };
	let endpoint;
	try { endpoint = resolveEndpoint(profile, req); }
	catch { return { status: "invalid" }; }
	if (!endpoint) return { status: "credentials" };
	const { api, baseUrl, apiKey, authHeader } = endpoint;
	const headers: Record<string, string> = { "content-type": "application/json", accept: "text/event-stream, application/json" };
	if (api === "anthropic-messages") headers["anthropic-version"] = "2023-06-01";
	if (api === "anthropic-messages" && !authHeader) headers["x-api-key"] = apiKey;
	else headers.authorization = "Bearer " + apiKey;
	try {
		const url = new URL(baseUrl.replace(/\/+$/, "") + routes[api]);
		const response = await fetch(url, {
			method: "POST", headers, body: JSON.stringify(payload(api, req.modelId.trim(), url.hostname)), signal, redirect: "error",
		});
		const httpStatus = response.status;
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			return { httpStatus, status: httpStatus === 401 || httpStatus === 403 ? "auth" : httpStatus === 404 ? "missing"
				: httpStatus === 429 ? "limited" : "http" };
		}
		const ok = await checkResponse(response, api).catch(() => false);
		return { httpStatus, status: signal.aborted ? "timeout" : ok ? "ok" : "response" };
	} catch { return { status: signal.aborted ? "timeout" : "network" }; }
}
