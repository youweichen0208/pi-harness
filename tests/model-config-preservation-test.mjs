// Exercise the same JSONC writer as omp_configure_model. Wire secrecy is checked
// independently by the workbench and model setup browser tests.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import { configurePiModel } from "../dist/server/pi/model-config.js";
import { writeProfile } from "./lib/pi-profile.mjs";

const profile = mkdtempSync(join(tmpdir(), "pi-model-preservation-"));
const file = join(profile, "models.json");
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
	const config = { providers: { fixture: original, peer } };
	const save = changes => configurePiModel(profile, { ...request, ...changes });
	writeProfile(profile, "// locally configured\n" + JSON.stringify(config, null, "\t").replace('"id": "chat",', '"id": "chat", // keep this note'));
	await save();
	assert.match(read(), /locally configured/);
	assert.deepEqual(parse(read()).providers, { fixture: { ...original, apiKey: request.apiKey }, peer });
	if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
	for (let i = 0; i < 2; i++) await save({ modelId: "another" });
	assert.deepEqual(parse(read()).providers.fixture.models, [...original.models, { id: "another", name: "another" }]);
	assert.match(read(), /keep this note/);
	await save({ apiKey: undefined, modelId: "inherited-key" });
	assert.equal(parse(read()).providers.fixture.apiKey, request.apiKey);
	assert.equal(parse(read()).providers.fixture.models.at(-1).id, "inherited-key");
	const before = read();
	for (const changes of [{ provider: "missing", apiKey: undefined }, { provider: "__proto__" }, { api: "openai-responses" },
		{ baseUrl: "https://example.invalid" }, { modelId: "" }, { apiKey: "" }, { apiKey: "!false" },
		{ modelIds: ["two"] }, { modelId: undefined, modelIds: [] }, { modelId: undefined, modelIds: ["a", " "] }]) {
		await assert.rejects(save(changes));
		assert.equal(read(), before);
	}
	for (const content of ['{"providers": [', '{"providers": true}', ...[{ inherited: true }, "from-external-file"].map(models =>
		JSON.stringify({ providers: { fixture: { ...original, models } } }))]) {
		writeProfile(profile, content);
		await assert.rejects(save());
		assert.equal(read(), content);
	}
	const compact = JSON.stringify(config) + "\r\n";
	writeProfile(profile, compact);
	await save({ apiKey: undefined });
	await save({ apiKey: original.apiKey });
	assert.equal(read(), compact, "no-op saves must preserve bytes");
	const batch = { modelId: undefined, modelIds: ["chat", " other ", "org/coder:2", "other"] };
	await save(batch);
	const saved = read();
	assert.deepEqual(parse(saved).providers.fixture, {
		...original, apiKey: request.apiKey, models: [...original.models, { id: "other", name: "other" }, { id: "org/coder:2", name: "org/coder:2" }],
	});
	await save(batch);
	assert.equal(read(), saved);
	// All assistants use a shared in-memory credential provider, never copied files.
	await save({ profile: "all", modelId: "shared", apiKey: undefined });
	assert.equal(parse(read()).providers.fixture.models.at(-1).id, "shared");
	for (const name of ["wiki", "ssh", "playground"]) {
		assert(!existsSync(join(profile, name, "models.json")));
		assert(!existsSync(join(profile, name, "auth.json")));
	}
	console.log("PASS Pi provider updates preserve comments, unrelated data, metadata and permissions");
} finally { rmSync(profile, { recursive: true, force: true, maxRetries: 4 }); }
