import type { Api, AuthResult, CredentialStore, Model } from "@earendil-works/pi-ai";
import { createAgentSessionServices, ModelRuntime, SettingsManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { AssistantBoot } from "./assistant.js";
import type { HostTool } from "./host-tools.js";
import type { RequestCollector } from "./request-collector.js";
import type { HostCall } from "./runtime.js";

export type RestrictedMonitorHooks = ReturnType<RequestCollector["createRestrictedHooks"]>;

/**
 * Wrap provider stream callbacks without registering any Pi extension, preserving
 * `assertRestricted()` (`extensions.length === 0`) for Wiki / SSH / Playground.
 */
function wrapProviderStream<F extends (model: any, context: any, options?: any) => any>(
	fn: F,
	hooks?: RestrictedMonitorHooks,
): F {
	if (!hooks) return fn;
	return ((model: Parameters<F>[0], context: Parameters<F>[1], options?: Parameters<F>[2]) => {
		const origPayload = options?.onPayload;
		const origResponse = options?.onResponse;
		const origStream = options?.onProviderStreamEvent;
		const wrappedOptions = {
			...options,
			onPayload: async (payload: unknown, resolvedModel: Model<Api>) => {
				const next = origPayload ? await origPayload(payload, resolvedModel) : undefined;
				const effective = next !== undefined ? next : payload;
				hooks.onPayload(effective, resolvedModel ?? model, options?.reasoning);
				return next;
			},
			onResponse: (response: { status: number; headers: Record<string, string> }, resolvedModel: Model<Api>) => {
				hooks.onResponse(response.status, response.headers);
				return origResponse?.(response, resolvedModel);
			},
			onProviderStreamEvent: (data: unknown, resolvedModel: Model<Api>) => {
				hooks.onStreamEvent(data, (resolvedModel ?? model)?.api);
				return origStream?.(data, resolvedModel);
			},
		};
		return fn(model, context, wrappedOptions);
	}) as F;
}

/** A credential listing or availability check must not trigger OAuth. This
 * store holds only one opaque reference. Resolve it on actual requests. */
class AssistantCredentials implements CredentialStore {
	constructor(private provider: string, private host: HostCall) {}
	async read(provider: string) {
		return provider === this.provider ? { type: "api_key" as const, key: this.provider } : undefined;
	}
	async list() { return [{ providerId: this.provider, type: "api_key" as const }]; }
	async modify(): Promise<never> { throw Error("Assistant credentials are read-only"); }
	async delete(): Promise<never> { throw Error("Assistant credentials are read-only"); }
	async resolve(key: string | undefined, signal: AbortSignal): Promise<AuthResult> {
		signal.throwIfAborted();
		if (key !== this.provider) throw Error("Unknown assistant credential");
		const auth = await this.host("model.auth", key) as AuthResult["auth"];
		signal.throwIfAborted();
		return { auth };
	}
}

export async function assistantServices(
	boot: AssistantBoot,
	agentDir: string,
	host: HostCall,
	cwd = process.cwd(),
	monitorHooks?: RestrictedMonitorHooks,
) {
	const { model, instructions } = boot;
	const { provider, id, name, baseUrl, api, reasoning, input, cost, contextWindow, maxTokens } = model;
	const credentials = new AssistantCredentials(provider, host);
	const modelRuntime = await ModelRuntime.create({ credentials, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
	// Use the SDK's own stream implementation, including provider-specific
	// request preparation. No extension code or credential data crosses IPC.
	if (!modelRuntime.getModel(provider, id)) {
		modelRuntime.registerProvider(provider, { baseUrl, api, models: [{ id, name, reasoning, input, cost, contextWindow, maxTokens }] });
	}
	const base = modelRuntime.getProvider(provider);
	if (!base) throw Error("Unavailable assistant provider");
	modelRuntime.registerNativeProvider({
		id: provider, name: base.name, baseUrl, getModels: () => [model],
		stream: wrapProviderStream(base.stream.bind(base), monitorHooks),
		streamSimple: wrapProviderStream(base.streamSimple.bind(base), monitorHooks),
		auth: { apiKey: {
			name: "Pi", async check({ credential }) { return credential?.key === provider ? { type: "api_key" } : undefined; },
			resolve: ({ credential, signal }) => credentials.resolve(credential?.key, signal),
		} },
	});
	return createAgentSessionServices({
		cwd, agentDir, modelRuntime, settingsManager: SettingsManager.inMemory({
			defaultProvider: provider, defaultModel: id, retry: { enabled: true, maxRetries: 2, baseDelayMs: 500 }, cacheWarming: "off",
		}),
		resourceLoaderOptions: {
			noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
			disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"], systemPromptOverride: () => instructions,
		},
	});
}

export function assertRestricted(session: AgentSession, tools: readonly HostTool[], boot: AssistantBoot) {
	const expected = tools.map(tool => tool.name).sort();
	const matches = (actual: string[]) => actual.length === expected.length && actual.sort().every((name, i) => name === expected[i]);
	if (!expected.length || !matches(session.getActiveToolNames()) || !matches(session.getAllTools().map(t => t.name)) ||
		session.model?.provider !== boot.model.provider || session.model.id !== boot.model.id ||
		session.resourceLoader.getExtensions().extensions.length || session.resourceLoader.getSkills().skills.length) {
		throw Error("Restricted Pi assistant failed its startup checks");
	}
}
