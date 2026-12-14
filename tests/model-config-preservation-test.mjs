// Exercise the same YAML writer as omp_configure_model. Wire secrecy is checked
// independently by the workbench and model setup browser tests.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { configureOmpModel } from "../dist/server/omp/model-config.js";

const profile = mkdtempSync(join(tmpdir(), "omp-model-preservation-"));
const file = join(profile, "models.yml");
const request = {
	type: "omp_configure_model", conversationId: "test", provider: "fixture", api: "openai-completions",
	modelId: "chat", baseUrl: "http://127.0.0.1:23456/v1", apiKey: "rotated-fixture",
};
const read = () => readFileSync(file, "utf8");
const original = {
	api: request.api, baseUrl: request.baseUrl, apiKey: "older-fixture", headers: { "X-Custom": "fixture" },
	compat: { futureField: { preserve: true } },
	models: [{ id: "chat", name: "Custom name", maxTokens: 1234, cost: { input: 2 } }, { id: "picture", type: "image" }],
};
try {
	const peer = { api: "anthropic-messages", baseUrl: "https://example.invalid", models: [{ id: "peer" }] };
	writeFileSync(file, "# locally configured\n" + stringify({ providers: { fixture: original, peer } }).replace("id: chat", "id: chat # keep this note"));
	configureOmpModel(profile, request);
	assert.match(read(), /# locally configured/);
	assert.deepEqual(parse(read()).providers, { fixture: { ...original, apiKey: request.apiKey }, peer });
	if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
	for (let i = 0; i < 2; i++) configureOmpModel(profile, { ...request, modelId: "another" });
	assert.deepEqual(parse(read()).providers.fixture.models, [...original.models, { id: "another", name: "another" }]);
	assert.match(read(), /# keep this note/);
	const inherited = { ...request, apiKey: undefined, modelId: "inherited-key" };
	configureOmpModel(profile, inherited);
	assert.equal(parse(read()).providers.fixture.apiKey, request.apiKey);
	assert.equal(parse(read()).providers.fixture.models.at(-1).id, inherited.modelId);
	const before = read();
	assert.throws(() => configureOmpModel(profile, { ...inherited, provider: "missing" }));
	assert.equal(read(), before);
	for (const change of [{ api: "openai-responses" }, { baseUrl: "https://example.invalid" }, { modelId: "" }, { apiKey: "" }]) {
		assert.throws(() => configureOmpModel(profile, { ...request, ...change }));
		assert.equal(read(), before);
	}
	for (const models of [{ inherited: true }, "from-external-file"]) {
		const content = stringify({ providers: { fixture: { ...original, models } } });
		writeFileSync(file, content);
		assert.throws(() => configureOmpModel(profile, request));
		assert.equal(read(), content);
	}
	// A no-op save must not reformat a profile maintained by OMP or
	// another editor (quotes, inline lists and line endings included).
	const compact = stringify({ providers: { fixture: original } }).replace(/\n/g, "\r\n");
	writeFileSync(file, compact);
	configureOmpModel(profile, { ...request, apiKey: undefined });
	assert.equal(read(), compact);
	configureOmpModel(profile, { ...request, apiKey: original.apiKey });
	assert.equal(read(), compact);
	writeFileSync(file, "providers: [");
	assert.throws(() => configureOmpModel(profile, request), /parsed/);
	assert.equal(read(), "providers: [");
	console.log("PASS OMP model save preserves metadata, other providers, file privacy and invalid input");
} finally { rmSync(profile, { recursive: true, force: true }); }
