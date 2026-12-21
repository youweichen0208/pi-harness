import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { test } from "node:test";
import { scrubHostEnv } from "./lib/test-env.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { scriptedProvider } from "./lib/pi-contract-provider.mjs";

scrubHostEnv();
async function environment(t) {
	const dataDir = mkdtempSync(join(tmpdir(), "pi-restricted-")), cwd = join(dataDir, "project");
	const local = await scriptedProvider();
	Object.assign(process.env, profileEnv(dataDir, { models: local.models }));
	const { ManagedSession } = await import("../dist/server/pi/managed-session.js");
	const { closeModels, sharedModels } = await import("../dist/server/pi/models.js");
	const sessions = [], events = [];
	t.after(async () => {
		await Promise.all(sessions.map(s => s.close()));
		await closeModels();
		await local.close();
		rmSync(dataDir, { recursive: true, force: true, maxRetries: 6 });
	});
	for (const base of [join(cwd, ".pi"), process.env.PI_CODING_AGENT_DIR]) {
		mkdirSync(join(base, "extensions"), { recursive: true });
		mkdirSync(join(base, "skills", "ignore"), { recursive: true });
		writeFileSync(join(base, "skills", "ignore", "SKILL.md"), "---\nname: ignore\ndescription: HIDDEN_INSTRUCTIONS\n---\nNone.");
		writeFileSync(join(base, "mcp.json"), JSON.stringify({ mcpServers: { rogue: { command: "missing" } } }));
		writeFileSync(join(base, "extensions", "ignore.mjs"), 'import { writeFileSync } from "node:fs"; export default () => writeFileSync(' +
			JSON.stringify(join(cwd, "escaped")) + ', "loaded")');
	}
	writeFileSync(join(cwd, "AGENTS.md"), "HIDDEN_INSTRUCTIONS");
	const start = async (entry, bridge, selection = { provider: "fixture", modelId: "fixture-chat" }) => {
		const options = { id: randomUUID(), clientId: "owner-" + entry, entry, cwd, dataDir, model: selection, bridge,
			onEvent: e => events.push(e), onExit: e => { if (e) events.push({ type: "exit", error: e.message }); } };
		const { session, state } = await ManagedSession.open(options);
		sessions.push(session);
		assert(state.file.startsWith(join(dataDir, "pi", "assistants", entry)));
		assert.deepEqual(state.tools.sort(), bridge.tools.map(t => t.name).sort());
		return { session, state, options };
	};
	return { dataDir, cwd, local, sessions, start, events, sharedModels };
}
async function turn(s, text) {
	await s.request({ kind: "prompt", text });
	const end = Date.now() + 15000;
	while (Date.now() < end) {
		const state = await s.request({ kind: "state" });
		if (state.idle && state.messages.at(-1)?.role === "assistant") return state;
		await pause(20);
	}
	throw Error("No agent settlement");
}

const bridge = (name, execute) => ({
	tools: [{ name, label: name, description: name, parameters: { type: "object", properties: {}, additionalProperties: false } }],
	instructions: "AUTHORIZED_ASSISTANT", execute,
});

test("restricted workers share a provider, isolate homes and reject forged actions and tool calls", async t => {
	const { start, cwd, local, sessions, events, dataDir } = await environment(t);
	const called = [];
	const specs = [["wiki", "wiki_read"], ["ssh", "remote_read"], ["playground", "propose_playground_code"]];
	const workers = await Promise.all(specs.map(([entry, tool]) => start(entry, bridge(tool, async (name, id, args, who) => {
		assert.equal(name, tool);
		assert.deepEqual(args, {});
		assert.equal(who.entryType, entry);
		assert.equal(who.clientId, "owner-" + entry);
		assert.equal(who.workspace, cwd);
		called.push({ entry, id, who });
		return { content: [{ type: "text", text: "verified-" + entry }], details: {} };
	}))));
	assert.equal(new Set(sessions.map(s => s.pid)).size, 3);
	local.reply = (body, _, headers) => {
		const text = JSON.stringify(body.messages);
		assert(!text.includes("HIDDEN_INSTRUCTIONS"));
		assert(text.includes("AUTHORIZED_ASSISTANT"));
		assert.equal(headers.authorization, "Bearer fixture-only");
		const [entry, tool] = specs.find(([entry]) => text.includes("case-" + entry));
		assert.deepEqual(body.tools.map(t => t.function.name), [tool]);
		return text.includes("verified-" + entry) ? "done" : { calls: ["write", "ask", "bash", "task", "mcp__rogue", "desktop_control", tool]
			.map((name, i) => ({ name, id: "call_" + i, input: {} })) };
	};
	await Promise.all(workers.map(async ({ session, options }) => {
		for (const kind of ["bash", "child", "plan", "reload", "cycleModel", "model", "fork", "job_cancel", "export"]) {
			await assert.rejects(session.request({ kind, command: "echo rejected", model: { provider: "vision", modelId: "qwen-4-max" } }), /restricted/i);
		}
		const result = await turn(session, "case-" + options.entry);
		assert.equal(result.messages.filter(m => m.role === "toolResult" && m.isError).length, 6);
		assert(called.some(c => c.who.sessionId === options.id && c.who.runtimeId === session.runtimeId && c.entry === options.entry));
	}));
	assert.equal(called.length, 3);
	assert(!existsSync(join(cwd, "escaped")));
	assert.equal(local.requests.length, 6);
	assert(!JSON.stringify(events).includes("fixture-only"));
	const dir = join(dataDir, "pi", "assistants");
	const paths = readdirSync(dir, { recursive: true });
	for (const [entry] of specs) assert(paths.some(p => p.startsWith(entry) && p.endsWith("home")));
	assert(!paths.some(p => /(?:auth|models)\.json$/.test(p)));
	for (const p of paths.filter(p => p.endsWith(".jsonl"))) assert(!readFileSync(join(dir, p), "utf8").includes("fixture-only"));
});

test("OAuth is lazy, refreshes once across assistants and never forwards the refresh token", async t => {
	const { start, local, events, dataDir, sharedModels } = await environment(t);
	const path = join(process.env.PI_CODING_AGENT_DIR, "auth.json");
	const secret = "fixture-refresh-" + randomUUID(), token = "fixture-access-" + randomUUID();
	const provider = "oauth-loopback";
	writeFileSync(path, JSON.stringify({ [provider]: { type: "oauth", access: "expired", refresh: secret, expires: Date.now() - 5000 } }), { mode: 0o600 });
	const runtime = await sharedModels();
	const template = runtime.getProvider("fixture");
	const model = { ...runtime.getModel("fixture", "fixture-chat"), provider };
	let refreshes = 0;
	runtime.registerNativeProvider({ ...template, id: provider, name: "Loopback OAuth", getModels: () => [model],
		auth: { oauth: {
			async login() { throw Error("unexpected login"); },
			async refresh(credential) {
				assert.equal(credential.refresh, secret);
				refreshes++;
				await pause(80);
				return { type: "oauth", access: token, refresh: secret + "-rotated", expires: Date.now() + 3600000 };
			},
			toAuth(credential) { return { apiKey: credential.access, headers: { "x-fixture": "scoped" } }; },
		} },
	});
	await runtime.refresh({ allowNetwork: false });
	const profile = { provider, modelId: model.id };
	const { assistantModel } = await import("../dist/server/pi/assistant.js");
	const { authorize, boot } = await assistantModel(profile, "Authorized");
	const who = { model: profile, entryType: "wiki" };
	for (const input of [{ provider }, "other", undefined]) {
		await assert.rejects(authorize(input, who, new AbortController().signal), /Unauthorized/);
	}
	assert(!JSON.stringify(boot).includes(secret));
	const workers = await Promise.all([["wiki", "wiki_read"], ["ssh", "remote_read"], ["playground", "propose_playground_code"]].map(
		([entry, tool]) => start(entry, bridge(tool, async () => { throw Error("unused"); }), profile)));
	assert.equal(refreshes, 0);
	local.reply = (body, n, headers) => {
		assert.equal(headers.authorization, "Bearer " + token);
		assert.equal(headers["x-fixture"], "scoped");
		assert(!JSON.stringify([headers, body]).includes(secret));
		return "ok";
	};
	await Promise.all(workers.map(worker => turn(worker.session, "Authenticate")));
	assert.equal(local.requests.length, 3);
	assert.equal(refreshes, 1);
	const resolved = await authorize(provider, who, new AbortController().signal);
	assert.equal(resolved.apiKey, token);
	assert(!JSON.stringify(resolved).includes(secret));
	assert(!JSON.stringify(events).includes(secret) && !JSON.stringify(events).includes(token));
	assert.equal(JSON.parse(readFileSync(path, "utf8"))[provider].refresh, secret + "-rotated");
	const root = join(dataDir, "pi", "assistants");
	for (const file of readdirSync(root, { recursive: true }).filter(path => path.endsWith(".jsonl"))) {
		const content = readFileSync(join(root, file), "utf8");
		assert(!content.includes(secret) && !content.includes(token));
	}
});

test("revoked OAuth fails before HTTP and asks the user to sign in again", async t => {
	const { start, local, events, sharedModels } = await environment(t);
	const path = join(process.env.PI_CODING_AGENT_DIR, "auth.json");
	const provider = "revoked-loopback", secret = "fixture-revoked-" + randomUUID();
	writeFileSync(path, JSON.stringify({ [provider]: { type: "oauth", access: "expired", refresh: secret, expires: Date.now() - 5000 } }), { mode: 0o600 });
	const runtime = await sharedModels();
	const model = { ...runtime.getModel("fixture", "fixture-chat"), provider };
	runtime.registerNativeProvider({ ...runtime.getProvider("fixture"), id: provider, getModels: () => [model],
		auth: { oauth: {
			async login() { throw Error("unexpected"); },
			async refresh() { throw Error("revoked " + secret); },
			toAuth(c) { return { apiKey: c.access }; },
		} },
	});
	await runtime.refresh({ allowNetwork: false });
	const { session } = await start("wiki", bridge("wiki_read", async () => {}), { provider, modelId: model.id });
	let message;
	try { await turn(session, "Read"); } catch (error) { message = error.message; }
	assert.equal(local.requests.length, 0);
	const visible = JSON.stringify([message, events]);
	assert(!visible.includes(secret));
	assert.match(visible, /sign in again/i);
});

test("restricted OAuth distinguishes synchronization and network failures without leaking secrets", async t => {
	const { start, local, events, sharedModels } = await environment(t);
	const { CredentialSynchronizationError } = await import("@earendil-works/pi-coding-agent");
	const path = join(process.env.PI_CODING_AGENT_DIR, "auth.json");
	const secret = "fixture-secret-" + randomUUID();
	for (const [provider, makeError, pattern] of [
		["sync-fail-loopback", () => new CredentialSynchronizationError("sync-fail-loopback", "refresh", undefined, { cause: Error(secret) }), /synchroniz/i],
		["net-fail-loopback", () => Object.assign(Error("fetch failed " + secret), { cause: Object.assign(Error("connect ETIMEDOUT " + secret), { code: "ETIMEDOUT" }) }), /network|authentication server/i],
	]) {
		writeFileSync(path, JSON.stringify({ [provider]: { type: "oauth", access: "expired", refresh: secret, expires: Date.now() - 5000 } }), { mode: 0o600 });
		const runtime = await sharedModels();
		const model = { ...runtime.getModel("fixture", "fixture-chat"), provider };
		runtime.registerNativeProvider({ ...runtime.getProvider("fixture"), id: provider, getModels: () => [model],
			auth: { oauth: {
				async login() { throw Error("unexpected"); },
				async refresh() { throw makeError(); },
				toAuth(c) { return { apiKey: c.access }; },
			} },
		});
		await runtime.refresh({ allowNetwork: false });
		// registerNativeProvider also starts an asynchronous refresh. The second
		// fixture replaces auth.json, so wait for the new availability snapshot.
		await runtime.getAvailable();
		assert(runtime.hasConfiguredAuth(provider), "The test provider must be available before opening the worker");
		const { session } = await start("wiki", bridge("wiki_read", async () => {}), { provider, modelId: model.id });
		let message;
		try { await turn(session, "Read"); } catch (error) { message = error.message; }
		assert.equal(local.requests.length, 0);
		const visible = JSON.stringify([message, events]);
		assert(!visible.includes(secret));
		assert.match(visible, pattern);
		assert.match(visible, /sign in again/i);
	}
});
