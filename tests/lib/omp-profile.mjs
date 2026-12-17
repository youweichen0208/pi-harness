import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A ready profile for rendering tests, with no external endpoint. Restricted
// assistants receive their own files only when requested by the fixture.
const unused = { providers: { fixture: {
	api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "unused",
	models: [{ id: "unused", name: "Unused", reasoning: false, input: ["text"], contextWindow: 65536, maxTokens: 4096 }],
} } };

// get_available_models waits for the shared network catalog even with a
// loopback-only model. Keep this list in sync with MODELS_DEV_CATALOG_PROVIDER_IDS
// and ambient AWS providers (including the separate Mantle catalog). A test that
// configures one of these providers still exercises its native discovery path.
const catalogProviders = [
	"alibaba-coding-plan", "amazon-bedrock", "bedrock-mantle", "anthropic", "azure", "cerebras", "cline-pass",
	"cloudflare-ai-gateway", "coreweave", "deepseek", "github-copilot", "google", "google-vertex", "groq",
	"huggingface", "kilo", "minimax", "minimax-cn", "minimax-code", "minimax-code-cn", "mistral", "modular",
	"moonshot", "nanogpt", "nvidia", "ollama-cloud", "openai", "opencode-go", "opencode-zen", "qwen-portal",
	"synthetic", "together", "umans", "venice", "xai", "xiaomi", "xiaomi-token-plan-ams",
	"xiaomi-token-plan-cn", "xiaomi-token-plan-sgp", "zai", "zenmux", "zhipu-coding-plan",
];

export function writeProfile(home, models, settings = {}) {
	const profile = join(home, ".omp", "agent");
	mkdirSync(profile, { recursive: true, mode: 0o700 });
	writeFileSync(join(profile, "models.yml"), JSON.stringify(models), { mode: 0o600 });
	writeFileSync(join(profile, "config.yml"), JSON.stringify({
		update: { auto: false }, retry: { enabled: false, modelFallback: false }, providers: { cacheWarming: "off" },
		disabledProviders: catalogProviders.filter(id => !Object.hasOwn(models.providers ?? {}, id)),
		...settings,
	}), { mode: 0o600 });
	return profile;
}

// Development Electron can otherwise inherit enabled desktop and browser
// defaults. Only initialize a fresh test profile. Reopens retain test changes.
export function fixtureDataDir(dataDir) {
	mkdirSync(dataDir, { recursive: true, mode: 0o700 });
	try {
		writeFileSync(join(dataDir, "document-extensions.json"), JSON.stringify({
			desktopDefaultEnabled: false, browserGlobalEnabled: false,
		}), { flag: "wx", mode: 0o600 });
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
	}
	return dataDir;
}

export function profileEnv(dataDir, { entries = ["chat"], models = unused, settings, home = join(dataDir, "omp-home") } = {}) {
	for (const entry of entries) {
		if (!["chat", "wiki", "ssh", "playground"].includes(entry)) throw Error("Unknown OMP profile");
		writeProfile(entry === "chat" ? home : join(dataDir, "omp", "profiles", entry), models, settings);
	}
	return { PI_WEB_OMP_HOME: home, PI_WEB_DATA_DIR: fixtureDataDir(dataDir) };
}

export const wikiFixtureEnv = dataDir => profileEnv(dataDir, { entries: ["chat", "wiki"] });
