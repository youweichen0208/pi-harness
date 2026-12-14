// OMP owns the provider catalog. Rotate a temporary key only at an idle
// boundary and observe the credentials on an actual local model turn.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { localModel } from "./lib/omp-model-fixture.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { connectWorkbench } from "./lib/omp-workbench.mjs";

const root = await mkdtemp(join(tmpdir(), "omp-model-boundary-"));
const data = join(root, "data");
const [first, second] = [randomUUID(), randomUUID()];
const gate = Promise.withResolvers();
const context = {
	name: "model configuration", requests: [],
	observeRequest(body, headers) {
		this.requests.push({ key: headers["x-api-key"] ?? headers.authorization?.replace(/^Bearer /, ""), body });
	},
	async reply(_body, index) {
		if (index === 1) await gate.promise;
		return "answer " + index;
	},
};
let provider, harness, wire, turn;
try {
	provider = await localModel(() => context);
	const api = "anthropic-messages", { baseUrl, model } = provider;
	const metadata = { id: model, name: "My model", maxTokens: 4096, contextWindow: 65536, input: ["text"], reasoning: false };
	const env = profileEnv(data, { models: { providers: { fixture: { api, baseUrl, apiKey: first, models: [metadata] } } } });
	// Exercise native profile precedence with only isolated, synthetic settings.
	const home = env.PI_WEB_OMP_HOME;
	const base = join(home, ".omp", "agent"), named = join(home, ".omp", "profiles", "review", "agent");
	await mkdir(join(named, ".."), { recursive: true });
	await rename(base, named);
	const file = join(named, "models.yml");
	const original = await readFile(file, "utf8");
	harness = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: root, HOME: home, USERPROFILE: home,
		PI_WEB_OMP_HOME: "", PI_CODING_AGENT_DIR: base, OMP_PROFILE: "review" } });
	wire = await connectWorkbench(harness.port, { check() { if (context.failure) throw context.failure; } });
	await wire.wait(() => wire.state?.omp?.ready || wire.state?.omp?.needsModel, "profile startup");
	assert.equal(wire.state.omp.profile, named);
	await wire.ready(model);
	const save = () => wire.send({ type: "omp_configure_model", profile: "chat", conversationId: wire.id,
		provider: "fixture", modelId: model, baseUrl, api, apiKey: second });
	turn = wire.turn("hold this turn");
	turn.catch(() => {}); // Always observed below or during cleanup.
	await wire.wait(() => context.requests.length === 1 && wire.state.isStreaming, "first model request");
	assert.equal(context.requests[0].key, first);
	assert.equal(context.requests[0].body.model, model);
	assert.equal(context.requests[0].body.max_tokens, metadata.maxTokens);
	save();
	await wire.wait(() => wire.events.some(m => m.type === "notice" && m.level === "error" && /idle/.test(m.text)), "busy update rejection");
	assert.equal(await readFile(file, "utf8"), original, "No configuration may change while the request is active");
	gate.resolve();
	assert.equal(await turn, "answer 1");
	const before = wire.events.length;
	save();
	await wire.wait(() => wire.events.slice(before).some(m => m.type === "models" && m.models.some(v => v.id === "fixture/" + model))
		&& wire.state.omp.ready && wire.state.model?.id === model, "runtime reload after key rotation");
	const persisted = parse(await readFile(file, "utf8")).providers.fixture;
	assert.equal(persisted.apiKey, second);
	await assert.rejects(readFile(join(base, "models.yml")), { code: "ENOENT" });
	assert.deepEqual(persisted.models, [metadata]);
	assert.equal(await wire.turn("use the updated model"), "answer 2");
	assert.deepEqual(context.requests.map(r => r.key), [first, second]);
	// Adding an alternative to a profile must never replace the model on
	// the session leaf or change the user's explicit native default.
	const added = "alternate-model";
	const offset = wire.events.length;
	wire.send({ type: "omp_configure_model", profile: "chat", conversationId: wire.id,
		provider: "fixture", modelId: added, baseUrl, api, apiKey: second });
	await wire.wait(() => wire.events.slice(offset).some(m => m.type === "models" && m.models.some(v => v.id === "fixture/" + added))
		&& wire.state.omp.ready, "added model available");
	await wire.request({ type: "get_state" }, m => m.type === "snapshot");
	assert.equal(wire.state.model?.id, model, "Saving an additional model must not select it");
	assert.equal(await wire.turn("still on my original model"), "answer 3");
	assert.equal(context.requests.at(-1).body.model, model);
	assert.equal(context.requests.at(-1).key, second);
	for (const key of [first, second]) assert(!JSON.stringify(wire.events).includes(key) && !harness.logs.includes(key));
	console.log("PASS OMP model rotation, busy rejection, metadata preservation and no key echo");
} finally {
	gate.resolve();
	wire?.close();
	await turn?.catch(() => {});
	await harness?.stop();
	await provider?.close();
	await rm(root, { recursive: true, force: true, maxRetries: 4 });
}
