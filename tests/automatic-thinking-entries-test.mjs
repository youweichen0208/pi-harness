// Four independent Pi workers, one local provider. Explicit thinking
// settings belong to each native conversation and survive concurrent sends.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { localModel } from "./lib/pi-model-fixture.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { connectWorkbench, textOf, toolName } from "./lib/pi-workbench.mjs";
import { startMockSsh } from "./lib/mock-ssh.mjs";

import { connectMockAgent } from "./lib/pi-ssh.mjs";

const root = await realpath(await mkdtemp(join(tmpdir(), "pi-thinking-")));
const cwd = join(root, "project"), home = join(root, "home"), data = join(root, "data");
const names = ["chat", "wiki", "ssh", "playground"];
const keys = Object.fromEntries(names.map(name => [name, randomUUID()]));
const requestGate = Promise.withResolvers();
const context = {
	name: "thinking-entries", requests: [],
	observeRequest(body, headers) {
		this.requests.push({ body, key: headers["x-api-key"] ?? headers.authorization?.replace(/^Bearer /, "") });
	},
	async reply(body) {
		const tag = JSON.stringify(body.messages.at(-1)).match(/proof-[a-z]+-\d+/)?.[0];
		if (!tag) return "probe";
		await requestGate.promise;
		return "return " + tag;
	},
};
let provider, harness, mock, main, wiki, pending;
try {
	await mkdir(cwd);
	provider = await localModel(() => context);
	mock = await startMockSsh(process.cwd());
	const providers = {};
	for (const name of names) {
		const model = { id: provider.model, name: "Local " + name, input: ["text"], reasoning: true, contextWindow: 65536, maxTokens: 16384,
			compat: { forceAdaptiveThinking: true } };
		providers[name] = { api: "anthropic-messages", baseUrl: provider.baseUrl, apiKey: keys[name], models: [model] };
	}
	const env = profileEnv(data, { home, models: { providers }, settings: { defaultThinkingLevel: "medium" } });
	harness = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: cwd } });
	const check = () => { if (context.failure) throw context.failure; };
	main = await connectWorkbench(harness.port, { check });
	wiki = await connectWorkbench(harness.port, { wikiCwd: cwd, check });
	await Promise.all([main.ready(), wiki.ready()]);
	assert.equal(main.state.model?.id, provider.model);
	assert.equal(wiki.state.model?.id, provider.model);
	assert(wiki.state.wiki && !main.state.wiki);
	const { agent, node } = await connectMockAgent(main, mock, provider.model);
	const pg = () => main.events.findLast(m => m.type === "playground_chat_state")?.state;
	const send = (action, extra) => main.send({ type: "playground_chat", requestId: randomUUID(), conversationId: pg()?.id, action, ...extra });
	send("open", { model: { provider: "fixture", id: provider.model } });
	await main.wait(() => pg()?.model?.id === provider.model, "Playground binding");
	wiki.send({ type: "set_model", conversationId: wiki.id, modelId: "wiki/" + provider.model });
	await node("agent_model", { provider: "ssh", modelId: provider.model }, agent().id);
	send("model", { model: { provider: "playground", id: provider.model } });
	await main.wait(() => pg().model?.provider === "playground" && agent().model?.provider === "ssh" &&
		wiki.state.model?.provider === "wiki" && main.state.model?.provider === "chat", "four model bindings");
	const sshLevel = agent().thinkingLevel;
	async function configure(chatLevel, wikiLevel, playgroundLevel) {
		main.send({ type: "set_thinking", level: chatLevel });
		wiki.send({ type: "set_thinking", level: wikiLevel });
		send("thinking", { thinking: playgroundLevel });
		await main.wait(() => main.state.thinkingLevel === chatLevel && wiki.state.thinkingLevel === wikiLevel &&
			pg().thinking === playgroundLevel, "independent thinking levels");
		assert.equal(agent().thinkingLevel, sshLevel);
		assert.equal(main.state.thinkingStatus.level, chatLevel);
		assert.equal(wiki.state.thinkingStatus.level, wikiLevel);
		assert.equal(pg().thinkingStatus.level, playgroundLevel);
	}
	const tools = {
		wiki: ["wiki_list_documents", "wiki_read", "wiki_search", "wiki_write"],
		ssh: ["remote_command", "remote_read", "remote_write"],
		playground: ["propose_playground_code"],
	};
	for (const [batch, levels] of [["high", "low", "medium"], ["low", "medium", "high"]].entries()) {
		await configure(...levels);
		const tag = entry => "proof-" + entry + "-" + batch;
		const expected = { chat: levels[0], wiki: levels[1], playground: levels[2], ssh: sshLevel };
		send("send", { text: tag("playground"), context: { code: "print(1)", parameters: "{}", output: "", partial: false, stale: false, truncated: false } });
		pending = Promise.all([main.turn(tag("chat")), wiki.turn(tag("wiki")), node("agent_prompt", { text: tag("ssh") }, agent().id)]);
		pending.catch(() => {});
		const requests = () => context.requests.filter(({ body }) => names.some(name => JSON.stringify(body.messages.at(-1)).includes(tag(name))));
		await main.wait(() => requests().length === 4, "four concurrent profile requests");
		for (const name of names) {
			const owned = requests().filter(({ body }) => JSON.stringify(body.messages).includes(tag(name)));
			assert.equal(owned.length, 1, "Repeated or cross-profile input");
			const { body, key } = owned[0];
			assert.equal(key, keys[name], "Unexpected profile credential");
			const active = body.tools.map(t => toolName(t.name)).sort();
			if (name === "chat") assert(active.includes("read") && !active.includes("wiki_write"));
			else assert.deepEqual(active, tools[name]);
			assert.equal(body.thinking?.type, "adaptive", name);
			assert.equal(body.output_config?.effort, expected[name], name + " outbound thinking level");
		}
		requestGate.resolve();
		await pending;
		await main.wait(() => !agent().running && !pg().running && [agent(), pg(), main.state, wiki.state].every(s =>
			s.messages.filter(m => m.role === "assistant" && textOf(m).includes("return proof-")).length === batch + 1), "four settled replies");
	}
	for (const key of Object.values(keys)) assert(!JSON.stringify([main.events, wiki.events]).includes(key));
	await node("disconnect");
	console.log("PASS concurrent native thinking levels, profile keys, assistant responses and exact restricted tool lists");
} catch (error) {
	console.error("Binding", main?.state?.model?.provider, wiki?.state?.model?.provider);
	console.error("Request modes", context.requests.map(({ body }) => [body.thinking, body.output_config]),
		"chat", main?.state?.thinkingStatus, "wiki", wiki?.state?.thinkingStatus);
	throw error;
} finally {
	requestGate.resolve();
	main?.close();
	wiki?.close();
	await pending?.catch(() => {});
	await harness?.stop();
	mock?.close();
	await provider?.close();
	await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
