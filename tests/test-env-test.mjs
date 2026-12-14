import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { profileEnv } from "./lib/omp-profile.mjs";
import { testEnv } from "./lib/test-env.mjs";

test("temporary OMP profiles skip unrelated catalog discovery and keep the fixture's own providers", t => {
	const root = mkdtempSync(join(tmpdir(), "omp-catalog-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const models = { providers: { anthropic: { baseUrl: "http://127.0.0.1:1" }, fixture: {} } };
	const settings = home => JSON.parse(readFileSync(join(home, ".omp", "agent", "config.yml"), "utf8"));
	const { PI_WEB_OMP_HOME: home } = profileEnv(root, { models, entries: ["chat", "wiki"] });
	for (const dir of [home, join(root, "omp", "profiles", "wiki")]) {
		const disabled = settings(dir).disabledProviders;
		assert(Array.isArray(disabled));
		assert(disabled.includes("openai") && disabled.includes("opencode-zen"));
		assert(!disabled.includes("anthropic") && !disabled.includes("fixture"));
	}
	profileEnv(root, { models, settings: { disabledProviders: ["fixture"] } });
	assert.deepEqual(settings(home).disabledProviders, ["fixture"]);
});

test("fresh test profiles disable desktop control and background browser access", t => {
	const root = mkdtempSync(join(tmpdir(), "omp-permissions-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const data = join(root, "data");
	const settings = join(data, "document-extensions.json");
	profileEnv(data);
	assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), { desktopDefaultEnabled: false, browserGlobalEnabled: false });
	const saved = { desktopDefaultEnabled: false, browserGlobalEnabled: false, backgroundEnabled: false };
	writeFileSync(settings, JSON.stringify(saved));
	profileEnv(data);
	assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), saved);
});

function check(source) {
	execFileSync(process.execPath, ["--input-type=module", "-e", `
		import assert from 'node:assert/strict';
		import {testEnv, scrubHostEnv} from ${JSON.stringify(new URL("./lib/test-env.mjs", import.meta.url).href)};
		${source}
	`], {
		env: { ...testEnv(), ANTHROPIC_API_KEY: "host-key", ANTHROPIC_AUTH_TOKEN: "host-token", ANTHROPIC_BASE_URL: "https://host.invalid", ANTHROPIC_MODEL: "host-model", OPENAI_API_KEY: "host-key", GEMINI_API_KEY: "host-key", HF_TOKEN: "host-token", COPILOT_GITHUB_TOKEN: "host-token", AWS_PROFILE: "host-profile", GOOGLE_APPLICATION_CREDENTIALS: "/host/credentials", GOOGLE_CLOUD_PROJECT: "host-project", GITHUB_TOKEN: "tooling-token", ELECTRON_RUN_AS_NODE: "1" },
		stdio: "pipe",
	});
}

test("child snapshots remove host model credentials/settings without mutating parent or tooling", () => {
	check(`
		const env = testEnv();
		for (const key of ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL','ANTHROPIC_MODEL','OPENAI_API_KEY','GEMINI_API_KEY','HF_TOKEN','COPILOT_GITHUB_TOKEN','AWS_PROFILE','GOOGLE_APPLICATION_CREDENTIALS','GOOGLE_CLOUD_PROJECT']) assert.equal(env[key], undefined, key);
		assert.equal(process.env.ANTHROPIC_API_KEY, 'host-key');
		assert.equal(env.GITHUB_TOKEN, 'tooling-token');
		assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
		assert.equal(testEnv({ANTHROPIC_API_KEY:'fixture-key'}).ANTHROPIC_API_KEY, 'fixture-key');
	`);
});

test("scrub clears host credentials once and preserves subsequent explicit fixture settings", () => {
	check(`
		scrubHostEnv();
		assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
		assert.equal(process.env.ANTHROPIC_BASE_URL, undefined);
		process.env.ANTHROPIC_API_KEY = 'fixture-key';
		process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:8999';
		const env = testEnv();
		assert.equal(env.ANTHROPIC_API_KEY, 'fixture-key');
		assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8999');
		assert.equal(env.GITHUB_TOKEN, 'tooling-token');
	`);
});
