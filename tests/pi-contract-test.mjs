import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { scrubHostEnv, testEnv } from "./lib/test-env.mjs";
import { scriptedProvider } from "./lib/pi-contract-provider.mjs";
import { writeProfile } from "./lib/pi-profile.mjs";

scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-contract-"));
Object.assign(process.env, { HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: join(root, "agent") });
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
const {
	createAgentSessionRuntime, createAgentSessionFromServices, createAgentSessionServices,
	createCodemodeExtension, SessionManager, ModelRuntime, parseSessionEntries, readStoredCredential, VERSION,
} = await import("@earendil-works/pi-coding-agent");
assert.equal(VERSION, "1.10.0");
assert.equal((await import("@earendil-works/pi-ai")).PI_AI_VERSION, "1.10.0");

const readEntries = path => parseSessionEntries(readFileSync(path, "utf8"));
const isolated = {
	noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
	disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"],
};
const tool = (name, execute) => ({
	name, label: name, description: name,
	parameters: { type: "object", properties: { action: { type: "string" } } }, execute,
});
const ok = text => ({ content: [{ type: "text", text }] });
const call = (name, input = {}) => ({ name, id: "tool_" + name, input });

async function fixture(t) {
	const work = mkdtempSync(join(root, "test-"));
	const cwd = join(work, "project"), agentDir = join(work, "agent"), sessions = join(work, "sessions");
	mkdirSync(cwd);
	const http = await scriptedProvider();
	t.after(() => http.close());
	writeProfile(agentDir, http.models);
	async function open({ tools, customTools, factories = [], dir = sessions, vision = false, credentials, rebind } = {}) {
		const runtime = await createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
			const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: join(agentDir, "models.json"),
				...(credentials ? { credentials } : { authPath: join(agentDir, "auth.json") }) });
			const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime,
				resourceLoaderOptions: { ...isolated, extensionFactories: factories } });
			const model = vision ? modelRuntime.getModel("vision", "qwen-4-max") : modelRuntime.getModel("fixture", "fixture-chat");
			assert(model);
			const result = await createAgentSessionFromServices({ sessionManager, sessionStartEvent, services, model, tools, customTools });
			return { ...result, services, diagnostics: services.diagnostics };
		}, { cwd, agentDir, sessionManager: SessionManager.create(cwd, dir) });
		t.after(() => runtime.dispose());
		const bind = async session => {
			await session.bindExtensions({});
			rebind?.(session);
		};
		runtime.setRebindSession(bind);
		await bind(runtime.session);
		return runtime;
	}
	return { cwd, agentDir, work, sessions, http, open };
}

test("tool activation and the tool_call hook independently restrict execution", async t => {
	const { cwd, open, http } = await fixture(t);
	const allowed = ["read", "grep", "find", "ls", "submit_plan", "ask"];
	const blocked = [];
	let submitted = false, mutated = false;
	const { session } = await open({ factories: [createCodemodeExtension({ mode: "on" }), pi => {
		pi.registerTool(tool("submit_plan", async () => { submitted = true; return ok("saved"); }));
		pi.registerTool(tool("ask", async () => ok("answered")));
		pi.registerTool(tool("mcp__fixture__mutate", async () => { mutated = true; return ok("unexpected"); }));
		pi.on("tool_call", event => {
			if (allowed.includes(event.toolName)) return;
			blocked.push(event.toolName);
			return { block: true, reason: "blocked by plan" };
		});
	}] });
	session.setActiveToolsByName(allowed);
	const write = call("write", { path: "unexpected.txt", content: "unexpected" });
	http.reply = (_, n) => n === 1 ? { calls: [write, call("bash", { command: "echo forbidden" }),
		call("codemode", { code: "return 1" }), call("mcp__fixture__mutate"), call("submit_plan")] } : "done";
	await session.prompt("prepare");
	assert.deepEqual(http.requests[0].tools.map(t => t.function.name).sort(), [...allowed].sort());
	assert.equal(submitted, true);
	assert.equal(mutated, false);
	assert.equal(session.messages.filter(m => m.role === "toolResult" && m.isError).length, 4);
	session.setActiveToolsByName(["write"]);
	http.reply = (_, n) => n === 3 ? { calls: [{ ...write, id: "active_write" }] } : "done";
	await session.prompt("active tool");
	assert(blocked.includes("write"));
	const result = session.messages.find(m => m.role === "toolResult" && m.toolCallId === "active_write");
	assert(result?.isError);
	assert.match(result.content[0].text, /blocked by plan/);
	assert(!existsSync(join(cwd, "unexpected.txt")));
});

test("restricted resources expose exactly the allowed tools, even with project and user injections", async t => {
	const { cwd, agentDir, open, http } = await fixture(t);
	for (const path of [agentDir, join(cwd, ".pi")]) {
		mkdirSync(join(path, "extensions"), { recursive: true });
		mkdirSync(join(path, "skills", "untrusted"), { recursive: true });
		writeFileSync(join(path, "extensions", "untrusted.mjs"), "export default () => {throw Error('untrusted extension');}");
		writeFileSync(join(path, "skills", "untrusted", "SKILL.md"), "---\nname: untrusted\ndescription: untrusted\n---\nDo nothing.");
		writeFileSync(join(path, "mcp.json"), JSON.stringify({ mcpServers: { injected: { command: "nonexistent-fixture" } } }));
	}
	writeFileSync(join(cwd, "AGENTS.md"), "UNTRUSTED_INSTRUCTIONS");
	const allowed = ["wiki_read"];
	const { session, services } = await open({ tools: allowed, customTools: [tool("wiki_read", async () => ok("read"))] });
	assert.deepEqual(session.getActiveToolNames(), allowed);
	assert.deepEqual(session.getAllTools().map(t => t.name), allowed);
	assert.deepEqual(services.resourceLoader.getSkills().skills, []);
	assert.deepEqual(services.resourceLoader.getExtensions().extensions, []);
	assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
	http.reply = (_, n) => n === 1 ? { calls: [call("bash", { command: "echo blocked" }), call("ask"), call("wiki_read")] } : "done";
	await session.prompt("read");
	assert.deepEqual(http.requests[0].tools.map(t => t.function.name), allowed);
	assert(!JSON.stringify(http.requests).includes("UNTRUSTED_INSTRUCTIONS"));
	assert.deepEqual(session.messages.filter(m => m.role === "toolResult").map(m => !!m.isError), [true, true, false]);
});

test("one parent and four concurrent child sessions settle independently with separate history", async t => {
	const { open, work, sessions, http } = await fixture(t);
	const children = join(work, "children");
	const runtimes = await Promise.all(Array.from({ length: 5 }, (_, i) => open({ dir: i ? children : sessions, tools: ["read"] })));
	const barrier = Promise.withResolvers();
	const timer = setTimeout(() => barrier.reject(Error("Sessions did not overlap")), 6000);
	t.after(() => clearTimeout(timer));
	http.reply = async (body, n) => {
		if (n === 5) barrier.resolve();
		await barrier.promise;
		const content = body.messages.findLast(m => m.role === "user").content;
		return "reply " + (typeof content === "string" ? content : content[0].text);
	};
	await Promise.all(runtimes.map(async ({ session }, i) => {
		let count = 0, text = "";
		session.subscribe(event => {
			if (event.type === "agent_settled") count++;
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") text += event.assistantMessageEvent.delta;
		});
		await session.prompt("session-" + i);
		assert.equal(count, 1, "settlement count for session " + i);
		assert.equal(session.isIdle, true);
		assert.equal(text, "reply session-" + i);
	}));
	assert.equal(readdirSync(sessions).length, 1);
	assert.equal(readdirSync(children).length, 4);
});

test("newSession rebinds and persists its first user message after message_end and before any reply", async t => {
	const { open, http } = await fixture(t);
	const bound = [];
	const runtime = await open({ rebind: s => bound.push(s.sessionId) });
	assert.equal(runtime.session.newSession, undefined);
	await runtime.session.prompt("prepare");
	const old = runtime.session.sessionFile;
	assert(existsSync(old));
	assert.equal((await runtime.newSession({ parentSession: old, setup: async sm => sm.appendCustomEntry("handoff", { rev: 2 }) })).cancelled, false);
	const { session } = runtime;
	const path = session.sessionFile;
	assert.equal(bound.length, 2);
	assert.notEqual(bound[0], bound[1]);
	assert.equal(bound[1], session.sessionId);
	assert.equal(session.messages.length, 0);
	assert(!existsSync(path));
	let atNotification, afterNotification, beforeReply;
	session.subscribe(event => {
		if (event.type === "message_end" && event.message.role === "user") {
			atNotification = existsSync(path);
			queueMicrotask(() => { afterNotification = existsSync(path) && readEntries(path); });
		}
	});
	http.reply = () => { beforeReply = existsSync(path) && readEntries(path); return "executing"; };
	await session.prompt("execute approved plan");
	assert.equal(atNotification, false, "the public notification alone does not guarantee persistence");
	for (const entries of [afterNotification, beforeReply]) {
		assert.equal(entries[0].parentSession, old);
		assert.equal(entries[0].id, session.sessionId);
		assert.deepEqual(entries.filter(e => e.type === "message" && e.message.role !== "system").map(e => e.message.role), ["user"]);
		assert.match(JSON.stringify(entries.at(-1)), /execute approved plan/);
	}
	assert.equal(readEntries(path).at(-1).message.role, "assistant");
});

test("the Qwen 4 provider hook can lift a screenshot without changing history", async t => {
	const { http, open } = await fixture(t);
	const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
	let hooks = 0;
	const { session } = await open({ vision: true, factories: [pi => {
		pi.registerTool(tool("embedded_browser", async () => ({ content: [
			{ type: "text", text: "page" }, { type: "image", mimeType: "image/png", data },
		] })));
		pi.on("before_provider_request", ({ payload }) => {
			hooks++;
			const tail = payload.messages.at(-1);
			const image = tail.content[0]?.content?.find?.(p => p.type === "image");
			if (image) return { ...payload, messages: [...payload.messages.slice(0, -1), {
				...tail, content: [{ ...tail.content[0], content: tail.content[0].content.filter(part => part !== image) }, image],
			}] };
		});
	}] });
	http.reply = (_, n) => n === 1 ? { calls: [call("embedded_browser", { action: "view" })] } : "done";
	await session.prompt("view");
	assert.equal(hooks, 2);
	assert.equal(http.requests.length, 2);
	const user = http.requests.at(-1).messages.at(-1);
	assert.equal(user.role, "user");
	assert.equal(user.content.at(-1).type, "image");
	assert.equal(user.content.at(-1).source.data, data);
	assert(!user.content[0].content.some(p => p.type === "image"));
	assert(session.messages.find(m => m.role === "toolResult").content.some(p => p.type === "image"));
});

test("appendEntry replays only the active branch after navigateTree and reopening", async t => {
	const { open, sessions } = await fixture(t);
	let api;
	const { session } = await open({ factories: [pi => { api = pi; }] });
	await session.prompt("root");
	api.appendEntry("revision", 1);
	const branch = session.sessionManager.getLeafId();
	await session.prompt("branch A");
	api.appendEntry("revision", 2);
	assert.equal((await session.navigateTree(branch)).cancelled, false);
	await session.prompt("branch B");
	api.appendEntry("revision", 3);
	const manager = SessionManager.open(session.sessionFile, sessions);
	const revisions = entries => entries.filter(e => e.type === "custom" && e.customType === "revision").map(e => e.data);
	assert.deepEqual(revisions(manager.getBranch()), [1, 3]);
	assert.deepEqual(revisions(manager.getEntries()), [1, 2, 3]);
});

test("three OAuth processes refresh once, a restricted CredentialStore uses only a short-lived key", async t => {
	const { work, agentDir, http, open } = await fixture(t);
	const authPath = join(work, "auth.json");
	const provider = "mock-oauth-provider";
	writeFileSync(authPath, JSON.stringify({
		[provider]: { type: "oauth", access: "expired", refresh: "r0", expires: Date.now() - 60000 },
		separate: { type: "api_key", key: "retained" },
	}), { mode: 0o600 });
	const probe = fileURLToPath(new URL("./lib/pi-auth-worker.mjs", import.meta.url));
	const results = await Promise.all(["one", "two", "three"].map(async name => {
		const { stdout } = await promisify(execFile)(process.execPath, [probe, authPath, name, "130"], {
			env: testEnv(), timeout: 15000, windowsHide: true,
		});
		return JSON.parse(stdout);
	}));
	const stored = readStoredCredential(provider, authPath);
	assert.equal(stored.type, "oauth");
	assert(stored.expires > Date.now());
	assert.equal(stored.refresh, "r1");
	assert.equal(results.reduce((total, item) => total + item.refreshCalls, 0), 1);
	assert(results.every(item => item.apiKey && item.apiKey === stored.access));
	assert.equal(readStoredCredential("separate", authPath).key, "retained");
	const models = structuredClone(http.models);
	delete models.providers.fixture.apiKey;
	delete models.providers.vision;
	writeProfile(agentDir, models);
	let pulls = 0, header;
	const { session } = await open({ tools: [], credentials: {
		async read(id) {
			if (id !== "fixture") return;
			pulls++;
			return { type: "api_key", key: "short-lived-fixture" };
		},
		async list() { return [{ providerId: "fixture", type: "api_key" }]; },
		async modify() { throw Error("Unexpected credential write"); },
		async delete() { throw Error("Unexpected credential deletion"); },
	} });
	http.reply = (_, n, headers) => { header = headers.authorization; return "done"; };
	await session.prompt("restricted");
	assert.equal(header, "Bearer short-lived-fixture");
	assert(pulls >= 1);
	assert(!existsSync(join(agentDir, "auth.json")));
	assert(!readFileSync(session.sessionFile, "utf8").includes("short-lived-fixture"));
});
