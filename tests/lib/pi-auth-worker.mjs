import { ModelRuntime } from "@earendil-works/pi-coding-agent";

const [authPath, workerName, delayMsRaw] = process.argv.slice(2);
const delayMs = Number(delayMsRaw || 70);

const runtime = await ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
let refreshCalls = 0;

runtime.registerNativeProvider({
	id: "mock-oauth-provider",
	name: "Mock OAuth",
	getModels: () => [{
		id: "mock-oauth-model",
		name: "Mock OAuth Model",
		provider: "mock-oauth-provider",
		api: "openai-completions",
		baseUrl: "http://127.0.0.1:1/v1",
		input: ["text"],
		contextWindow: 128000,
		maxTokens: 4096,
		reasoning: false,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	}],
	auth: {
		oauth: {
			async login() { throw new Error("unused"); },
			async refresh(cred) {
				refreshCalls++;
				await new Promise((r) => setTimeout(r, delayMs));
				const seq = Number(String(cred.refresh).replace(/^r/, "")) + 1;
				return {
					type: "oauth",
					access: `access-${seq}-${workerName}`,
					refresh: `r${seq}`,
					expires: Date.now() + 3600_000,
				};
			},
			toAuth(cred) {
				return { apiKey: cred.access };
			},
		},
	},
});

const authResult = await runtime.getAuth("mock-oauth-provider");
await runtime.settleCredentialWrites();
process.stdout.write(JSON.stringify({ workerName, refreshCalls, apiKey: authResult?.auth?.apiKey }) + "\n");
