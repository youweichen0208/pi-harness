/** Real OMP and workbench, synthetic Chat credentials and loopback inference only. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { localModel } from "./lib/omp-model-fixture.mjs";
import { connectWorkbench, requestToolNames, toolName } from "./lib/omp-workbench.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { cachedOmp, removeOmpFixture } from "./lib/remove-omp-fixture.mjs";

const root = await mkdtemp(join(tmpdir(), "pg-shared-"));
const cwd = join(root, "project"), data = join(root, "data");
const keys = [randomUUID(), randomUUID(), randomUUID()];
const header = randomUUID();
const exposed = text => [...keys, header].some(value => text.includes(value));
const fixture = {
	name: "playground", requests: [],
	observeRequest(body, headers) {
		const key = headers["x-api-key"] ?? headers.authorization?.replace(/^Bearer /, "");
		this.requests.push({ model: body.model, tools: requestToolNames(body).map(toolName),
			source: keys.indexOf(key), custom: headers["x-test-header"] === header });
	},
	reply() { return "Local Playground reply."; },
};
const provider = await localModel(() => fixture);
const model = id => ({ id, name: "Label " + id, reasoning: false, input: ["text"], contextWindow: 65536, maxTokens: 4096 });
const models = { providers: {
	primary: { api: "anthropic-messages", baseUrl: provider.baseUrl, apiKey: keys[0], models: [model("first"), model("same-id")] },
	second: { api: "anthropic-messages", baseUrl: provider.baseUrl, apiKey: keys[1], headers: { "x-test-header": header }, models: [model("same-id")] },
} };
const env = profileEnv(data, { models, settings: { modelRoles: { default: "primary/first" } } });
const pgHome = join(data, "omp", "profiles", "playground");
const chatFile = join(env.PI_WEB_OMP_HOME, ".omp", "agent", "models.yml");
const original = await readFile(chatFile, "utf8");
let harness, wire;
const clientId = randomUUID();
const pg = () => wire.events.findLast(m => m.type === "playground_chat_state")?.state;
const send = (action, opts = {}) => wire.send({ type: "playground_chat", action, requestId: randomUUID(), conversationId: pg()?.id, ...opts });
const context = { code: "print(1)", parameters: "{}", output: "", partial: false, stale: false, truncated: false };
async function start() {
	harness = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: cwd, PI_WEB_PLAYGROUND: "off" } });
	wire = await connectWorkbench(harness.port, { clientId, observe(m) {
		if (m.type === "playground_chat_error" && m.requestId !== "invalid") wire.fail(Error(m.error));
	} });
	await wire.ready();
}
async function stop() {
	wire?.close();
	await harness?.stop();
	if (wire) assert(!exposed(JSON.stringify(wire.events)) && !exposed(harness.logs), "no credentials on the wire or in logs");
}
async function ask(n) {
	send("send", { text: "Question " + n, context });
	await wire.wait(() => !pg().running && pg().messages.filter(m => m.role === "assistant").length >= n, "local answer " + n);
	assert(!pg().error, pg().error);
}
try {
	await mkdir(cwd);
	await start();
	wire.send({ type: "set_model", conversationId: wire.id, modelId: "second/same-id" });
	await wire.wait(() => wire.state.model?.provider === "second", "switch Chat before opening Playground");
	send("open", { model: { provider: "primary", id: "first" } });
	await wire.wait(() => pg(), "Playground models");
	assert.equal(pg().model?.provider, "second");
	assert.equal(pg().model?.name, "Label same-id");
	assert.deepEqual(pg().models.map(m => m.provider + "/" + m.id).sort(), ["primary/first", "primary/same-id", "second/same-id"]);
	const id = pg().id;
	const profileRoot = join(pgHome, ".omp");
	const temporary = (await readdir(profileRoot)).filter(name => name.startsWith("chat-model-"));
	assert.equal(temporary.length, 1);
	const projected = await readFile(join(profileRoot, temporary[0], "models.yml"), "utf8");
	assert(!exposed(projected));
	assert.deepEqual(Object.keys(JSON.parse(projected).providers), ["second"]);
	send("model", { requestId: "invalid", model: { provider: "bogus", id: "same-id" } });
	await wire.wait(() => wire.events.some(m => m.type === "playground_chat_error" && m.requestId === "invalid"), "reject unknown model");
	await ask(1);
	send("model", { model: { provider: "primary", id: "same-id" } });
	await wire.wait(() => pg().model?.provider === "primary", "switch provider without losing the transcript");
	assert.equal(pg().id, id);
	assert(pg().messages.some(m => m.role === "assistant"));
	await ask(2);
	assert.equal(wire.state.model.provider, "second");
	assert.deepEqual(fixture.requests, [1, 0].map(source => ({ source, custom: source === 1, model: "same-id", tools: ["propose_playground_code"] })));
	send("new");
	await wire.wait(() => pg().id !== id, "new Playground conversation");
	assert.equal(pg().model.provider, "second");
	send("switch", { targetId: id });
	await wire.wait(() => pg().id === id, "resume Playground conversation");
	assert.equal(pg().model.provider, "primary");
	await stop();
	await start();
	send("open");
	await wire.wait(() => pg(), "restore Playground selection");
	assert.equal(pg().model?.provider, "primary");
	assert.equal(pg().model?.id, "same-id");
	assert.equal(pg().messages.filter(m => m.role === "assistant").length, 2);
	assert.equal(fixture.requests.length, 2, "no replay on session changes");
	assert.equal(await readFile(chatFile, "utf8"), original);
	models.providers.primary.apiKey = keys[2];
	await writeFile(chatFile, JSON.stringify(models));
	await wire.request({ type: "playground_chat", action: "open", requestId: randomUUID() }, m => m.type === "playground_chat_state");
	await ask(3);
	assert.equal(fixture.requests[2].source, 2, "refresh credentials even when the model ID stays the same");
	await writeFile(chatFile, JSON.stringify({ providers: { second: models.providers.second } }));
	send("open");
	await wire.wait(() => pg().models.length === 1, "drop removed models");
	assert.equal(pg().model, undefined, "a removed selection never falls back to another provider");
	assert.equal((await readdir(profileRoot)).some(name => name.startsWith("chat-model-")), false);
	console.log("PASS Playground follows Chat, switches duplicate IDs, isolates credentials and tools, and restores history without replay");
} finally {
	await stop();
	await provider.close();
	await removeOmpFixture(root, [env.PI_WEB_OMP_HOME, pgHome], cachedOmp(process.env.HARNESS_TEST_OMP_CACHE ?? join(tmpdir(), "pi-harness-test-omp")));
}
