import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

const unused = { providers: { fixture: {
	api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "unused",
	models: [{ id: "unused", name: "Unused", reasoning: false, input: ["text"], contextWindow: 65536, maxTokens: 4096 }],
} } };

function isolatedDirectory(path) {
	// Match fs.promises.realpath used by the harness: Windows TEMP may use
	// an 8.3 name and macOS /var may alias /private/var. Only the trusted
	// root may be an alias. Check every child before creating directories.
	const inside = value => value && value !== ".." && !value.startsWith(".." + sep) && !isAbsolute(value);
	const temp = realpathSync.native(tmpdir());
	const rel = [relative(tmpdir(), path), relative(temp, path)].find(inside);
	if (!rel) throw Error("A Pi test profile must be in an isolated temporary directory");
	let current = temp;
	for (const name of rel.split(sep)) {
		current = join(current, name);
		if (!existsSync(current)) mkdirSync(current, { mode: 0o700 });
		if (!lstatSync(current).isDirectory()) throw Error("Unsafe fixture directory");
	}
	if (!inside(relative(temp, realpathSync.native(path)))) throw Error("Unsafe fixture directory");
}

export function writeProfile(agentDir, models = unused, settings = {}) {
	isolatedDirectory(agentDir);
	for (const name of ["models.json", "settings.json"]) {
		const path = join(agentDir, name);
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Unsafe fixture file");
	}
	writeFileSync(join(agentDir, "models.json"), typeof models === "string" ? models : JSON.stringify(models), { mode: 0o600 });
	const [provider, config] = Object.entries(models.providers ?? {})[0] ?? [];
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
		defaultProvider: provider, defaultModel: config?.models?.[0]?.id, retry: { enabled: false },
		cacheWarming: "off", ...settings,
	}), { mode: 0o600 });
	return agentDir;
}

export function fixtureDataDir(dataDir) {
	isolatedDirectory(dataDir);
	if (!existsSync(join(dataDir, "document-extensions.json"))) {
		writeFileSync(join(dataDir, "document-extensions.json"), JSON.stringify({
			desktopDefaultEnabled: false, browserGlobalEnabled: false,
		}), { flag: "wx", mode: 0o600 });
	}
	return dataDir;
}

export const wikiFixtureEnv = dataDir => profileEnv(dataDir);

export function profileEnv(dataDir, { models, settings, home = join(dataDir, "home") } = {}) {
	const agentDir = join(home, ".pi", "agent");
	writeProfile(agentDir, models, settings);
	return { HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agentDir, PI_WEB_DATA_DIR: fixtureDataDir(dataDir) };
}
