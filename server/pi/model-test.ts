import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, AssistantMessage, CredentialStore, Model } from "@earendil-works/pi-ai";
import type { ClientMessage, PiModelTestStatus } from "../protocol.js";
import { isRecord } from "./presentation.js";
import { literalApiKey, readPiProvider, supportsModelApi, supportsModelEndpoint, validModelId, validProviderId } from "./model-config.js";
import { loadModelRuntime } from "./models.js";

type TestRequest = Extract<ClientMessage, { type: "pi_test_model" }>;
type TestOutcome = { status: PiModelTestStatus; httpStatus?: number };
type Probe = { runtime: ModelRuntime; cleanup?: () => Promise<void> };
type Resolution = { outcome: TestOutcome } | Probe;
const prompt = "Reply OK.";
const maxResponseBytes = 65536;

/** A draft runtime must not read, refresh or persist the host's credentials. */
const emptyCredentials: CredentialStore = {
	read: async () => undefined,
	list: async () => [],
	modify: async (_provider, fn) => fn(undefined),
	delete: async () => {},
};

function sameRoute(a: { api: string; baseUrl: string }, b: { api: string; baseUrl: string }) {
	return a.api === b.api && a.baseUrl.replace(/\/+$/, "") === b.baseUrl.replace(/\/+$/, "");
}

function sameSavedRoute(saved: Record<string, unknown> | undefined, connection: NonNullable<TestRequest["connection"]>) {
	return !!saved && typeof saved.api === "string" && typeof saved.baseUrl === "string" &&
		sameRoute({ api: saved.api, baseUrl: saved.baseUrl }, connection);
}

function sameEndpoint(model: Model<Api>, connection: NonNullable<TestRequest["connection"]>) {
	return sameRoute(model, connection);
}

function modelDefinition(saved: Record<string, unknown> | undefined, modelId: string) {
	if (saved && Array.isArray(saved.models)) {
		const model = saved.models.find(item => isRecord(item) && item.id === modelId);
		if (model) return model;
	}
	return { id: modelId, name: modelId };
}

/** Build an isolated, temporary models.json only for a literal-key draft. An
 * exact saved endpoint may retain request headers/compat; an edited one cannot. */
async function draftRuntime(profile: string, req: TestRequest, signal: AbortSignal): Promise<Resolution> {
	const connection = req.connection!;
	let saved: Record<string, unknown> | undefined;
	try { saved = readPiProvider(profile, req.provider); }
	catch { return { outcome: { status: "invalid" } }; }
	const exact = sameSavedRoute(saved, connection);
	const provider = {
		...(exact ? saved : {}),
		api: connection.api,
		baseUrl: connection.baseUrl,
		apiKey: connection.apiKey,
		models: [modelDefinition(exact ? saved : undefined, req.modelId.trim())],
	};
	const directory = await mkdtemp(join(tmpdir(), "pi-model-probe-"));
	const cleanup = () => rm(directory, { recursive: true, force: true });
	try {
		const modelsPath = join(directory, "models.json");
		await writeFile(modelsPath, JSON.stringify({ providers: { [req.provider]: provider } }), { mode: 0o600 });
		const runtime = await ModelRuntime.create({
			modelsPath,
			credentials: emptyCredentials,
			allowModelNetwork: false,
			refreshOnCreate: false,
			signal,
		});
		return { runtime, cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}

async function resolveProbe(profile: string, req: TestRequest, signal: AbortSignal): Promise<Resolution> {
	if (!validProviderId(req.provider) || !validModelId(req.modelId)) return { outcome: { status: "invalid" } };
	const connection = req.connection;
	if (connection !== undefined && (!isRecord(connection) || !supportsModelApi(connection.api) || !supportsModelEndpoint(connection.baseUrl))) {
		return { outcome: { status: "invalid" } };
	}
	if (connection?.apiKey !== undefined && !literalApiKey(connection.apiKey)) return { outcome: { status: "invalid" } };

	if (!connection?.apiKey) {
		if (connection) {
			let saved: Record<string, unknown> | undefined;
			try { saved = readPiProvider(profile, req.provider); }
			catch { return { outcome: { status: "invalid" } }; }
			// Never resolve or send a saved credential for a client-edited route.
			if (!sameSavedRoute(saved, connection)) {
				return { outcome: { status: "credentials" } };
			}
		}
		try {
			const runtime = await loadModelRuntime(profile);
			return { runtime };
		} catch { return { outcome: { status: signal.aborted ? "timeout" : "invalid" } }; }
	}

	try { return await draftRuntime(profile, req, signal); }
	catch { return { outcome: { status: signal.aborted ? "timeout" : "invalid" } }; }
}

/** Keep the old probe's transport guards while delegating payload, auth,
 * headers, compatibility and stream parsing to Pi. */
const boundedFetch: typeof fetch = async (input, init) => {
	const response = await fetch(input, { ...init, redirect: "error" });
	if (!response.body) return response;
	let size = 0;
	const limit = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			size += chunk.byteLength;
			if (size > maxResponseBytes) {
				controller.error(new Error("Model probe response exceeded 64 KiB"));
				return;
			}
			controller.enqueue(chunk);
		},
	});
	return new Response(response.body.pipeThrough(limit), {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
};

function httpOutcome(status: number): TestOutcome {
	return { httpStatus: status, status: status === 401 || status === 403 ? "auth" : status === 404 ? "missing"
		: status === 429 ? "limited" : status >= 400 ? "http" : "response" };
}

function hasInference(message: AssistantMessage) {
	return message.content.some(block =>
		block.type === "text" && !!block.text.trim() ||
		block.type === "thinking" && !!block.thinking.trim() ||
		block.type === "toolCall");
}

/** One bounded inference probe through the same Pi ModelRuntime request/auth
 * path as chat. No agent session, tools, history, retries or model-config writes. */
export async function testPiModel(profile: string, req: TestRequest, signal = AbortSignal.timeout(15000)): Promise<TestOutcome> {
	let resolved: Resolution;
	try { resolved = await resolveProbe(profile, req, signal); }
	catch { return { status: signal.aborted ? "timeout" : "invalid" }; }
	if ("outcome" in resolved) return resolved.outcome;
	const { runtime, cleanup } = resolved;
	let httpStatus: number | undefined;
	try {
		const model = runtime.getModel(req.provider, req.modelId.trim());
		if (!model) return { status: "missing" };
		if (!supportsModelApi(model.api) || !supportsModelEndpoint(model.baseUrl)) return { status: "invalid" };
		if (req.connection && !sameEndpoint(model, req.connection)) return { status: "credentials" };

		let auth;
		try { auth = await runtime.getAuth(model, { signal }); }
		catch { return { status: signal.aborted ? "timeout" : "credentials" }; }
		if (!auth) return { status: signal.aborted ? "timeout" : "credentials" };

		const message = await runtime.completeSimple(model, {
			messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
		}, {
			signal,
			maxTokens: 16,
			maxRetries: 0,
			fetch: boundedFetch,
			onResponse: response => { httpStatus ??= response.status; },
		});
		if (signal.aborted) return { httpStatus, status: "timeout" };
		if (httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300)) return httpOutcome(httpStatus);
		if (message.stopReason === "error") return httpStatus !== undefined ? httpOutcome(httpStatus) : { status: "network" };
		return { httpStatus, status: message.stopReason !== "aborted" && hasInference(message) ? "ok" : "response" };
	} catch {
		if (signal.aborted) return { httpStatus, status: "timeout" };
		return httpStatus !== undefined ? httpOutcome(httpStatus) : { status: "network" };
	} finally {
		if (cleanup) {
			await runtime.settleCredentialWrites().catch(() => {});
			await cleanup().catch(() => {});
		}
	}
}
