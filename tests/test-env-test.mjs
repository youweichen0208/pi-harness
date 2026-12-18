import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { profileEnv, writeProfile } from "./lib/pi-profile.mjs";
import { testEnv } from "./lib/test-env.mjs";

test("temporary Pi profiles opt out of live discovery and keep only the fixture providers", t => {
	const root = mkdtempSync(join(tmpdir(), "pi-catalog-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const models = { providers: { fixture: { baseUrl: "http://127.0.0.1:1" } } };
	const env = testEnv(profileEnv(root, { models }));
	assert.equal(env.PI_OFFLINE, "1");
	assert.equal(env.AWS_EC2_METADATA_DISABLED, "true");
	const config = join(env.PI_CODING_AGENT_DIR, "models.json");
	assert.deepEqual(JSON.parse(readFileSync(config, "utf8")), models);
});

test("fresh test profiles disable desktop control and background browser access", t => {
	const root = mkdtempSync(join(tmpdir(), "pi-permissions-"));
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
		assert.equal(env.AWS_EC2_METADATA_DISABLED, "true");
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

test("the native path of a temporary directory is accepted even when TEMP is an alias", async t => {
	const { realpath } = await import("node:fs/promises");
	const root = mkdtempSync(join(tmpdir(), "pi-real-temp-"));
	t.after(() => rmSync(root, { force: true, recursive: true, maxRetries: 5 }));
	const physical = await realpath(root);
	for (const base of [root, physical]) {
		const env = profileEnv(join(base, "data"));
		assert.equal(await realpath(env.HOME), join(physical, "data", "home"));
	}
});

test("Pi fixtures isolate HOME and reject unsafe directories or hard-linked profile files", async t => {
	const { existsSync, mkdirSync, linkSync, symlinkSync } = await import("node:fs");
	const root = mkdtempSync(join(tmpdir(), "pi-profile-"));
	t.after(() => rmSync(root, { force: true, recursive: true, maxRetries: 5 }));
	const env = profileEnv(root);
	assert.equal(env.PI_CODING_AGENT_DIR, join(env.HOME, ".pi", "agent"));
	assert.equal(env.HOME, env.USERPROFILE);
	const settings = JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR, "settings.json"), "utf8"));
	assert.equal(settings.defaultProvider, "fixture");
	assert.equal(settings.defaultModel, "unused");
	assert.equal(settings.retry.enabled, false);
	assert.throws(() => writeProfile(tmpdir()), /isolated temporary/);
	const source = join(root, "existing");
	mkdirSync(source);
	const sentinel = join(source, "fixture");
	writeFileSync(sentinel, "preserved");
	const another = join(root, "unsafe");
	mkdirSync(another);
	linkSync(sentinel, join(another, "models.json"));
	assert.throws(() => writeProfile(another), /Unsafe fixture/);
	assert.equal(readFileSync(sentinel, "utf8"), "preserved");
	const symlink = join(root, "symlink");
	symlinkSync(source, symlink, "junction");
	assert.throws(() => writeProfile(symlink), /Unsafe fixture/);
	assert(!existsSync(join(source, "models.json")));
});
