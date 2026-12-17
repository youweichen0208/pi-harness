// Exercise the same YAML writer as omp_configure_model. Wire secrecy is checked
// independently by the workbench and model setup browser tests.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
	const { modelId, ...connection } = request;
	const batch = { ...connection, modelIds: [modelId, " other ", "org/coder:2", "other"] };
	configureOmpModel(profile, batch);
	const saved = read();
	assert.deepEqual(parse(saved).providers.fixture, {
		...original, apiKey: request.apiKey, models: [...original.models, { id: "other", name: "other" }, { id: "org/coder:2", name: "org/coder:2" }],
	});
	configureOmpModel(profile, { ...batch, apiKey: undefined });
	assert.equal(read(), saved, "an unchanged batch must leave the file untouched");
	for (const modelIds of [[], "one", {}, null, ["first", false], ["first", " "], ["first", "b\nad"], ["first", "x".repeat(241)]]) {
		assert.throws(() => configureOmpModel(profile, { ...batch, apiKey: "must-not-rotate", modelIds }));
		assert.equal(read(), saved, "invalid batches cannot append a prefix or rotate the key");
	}
	assert.throws(() => configureOmpModel(profile, { ...batch, modelId }));
	assert.equal(read(), saved);
	configureOmpModel(profile, { ...batch, provider: "another" });
	assert.deepEqual(parse(read()).providers.another.models.map(m => m.id), ["chat", "other", "org/coder:2"]);
	const assistants = { wiki: join(profile, "wiki"), ssh: join(profile, "ssh"), playground: join(profile, "pg") };
	const assistantFile = name => join(assistants[name], "models.yml");
	const snapshot = read();
	const shared = { ...request, profile: "all", modelId: "shared", apiKey: undefined };
	mkdirSync(assistants.ssh);
	for (const content of ["providers: [", stringify({ providers: { fixture: peer } }),
		stringify({ providers: { fixture: { ...original, apiKey: "unrelated-local-key" } } })]) {
		writeFileSync(assistantFile("ssh"), content);
		assert.throws(() => configureOmpModel(profile, shared, assistants));
		assert.equal(read(), snapshot, "one conflict blocks all writes");
		assert.equal(readFileSync(assistantFile("ssh"), "utf8"), content);
		assert(!existsSync(assistantFile("wiki")));
	}
	// Force a write error after preflight. Chat and Wiki have to roll back.
	writeFileSync(join(profile, "blocked"), "not a directory");
	assert.throws(() => configureOmpModel(profile, shared, { ...assistants, ssh: join(profile, "blocked") }));
	assert.equal(read(), snapshot);
	assert(!existsSync(assistantFile("wiki")));
	writeFileSync(assistantFile("ssh"), stringify({ providers: { peer } }));
	configureOmpModel(profile, shared, assistants);
	for (const name of ["wiki", "ssh"]) {
		const native = parse(readFileSync(assistantFile(name), "utf8")).providers;
		assert.equal(native.fixture.apiKey, request.apiKey);
		assert.deepEqual(native.fixture.models.map(m => m.id), ["shared"], "do not transfer unrelated Chat models");
		assert.equal(native.another, undefined);
		if (name === "ssh") assert.deepEqual(native.peer, peer);
	}
	assert(!existsSync(assistantFile("playground")), "keep the existing dynamic Chat projection");
	configureOmpModel(profile, { ...shared, apiKey: "new-key" }, assistants);
	for (const name of ["wiki", "ssh"]) assert.equal(parse(readFileSync(assistantFile(name), "utf8")).providers.fixture.apiKey, "new-key");
	writeFileSync(file, "providers: [");
	assert.throws(() => configureOmpModel(profile, request), /parsed/);
	assert.equal(read(), "providers: [");
	console.log("PASS OMP model save preserves metadata, other providers, file privacy and invalid input");
} finally { rmSync(profile, { recursive: true, force: true }); }
