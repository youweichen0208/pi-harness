import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedHarness } from "./isolated-server.mjs";
import { connectWorkbench } from "./pi-workbench.mjs";
import { localModel } from "./pi-model-fixture.mjs";
import { profileEnv } from "./pi-profile.mjs";
import { testEnv } from "./test-env.mjs";

/** Only provider replies are scripted. Run the production server and SDK. */
export async function offlineCase(name, run, { browser = false, noRequests = false, maxRequests = 16, model = "fixture", desktop = false } = {}) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "pi-case-")));
	const data = join(root, "data"), cwd = join(root, "project"), home = join(root, "home");
	const profile = join(home, ".pi", "agent"), clientId = randomUUID();
	const clients = new Set(), requests = [], tools = new Map(), evidence = [];
	const c = { name, data, cwd, home, profile, clientId, requests, evidence, tools, live: false, withBrowser: browser,
		observeRequest(body, headers) {
			assert(!noRequests && requests.length < maxRequests, "Unexpected model request in " + name);
			assert.equal(headers["x-api-key"], local.apiKey);
			c.beforeForward?.(body);
			requests.push(body);
		},
		check() { if (c.failure) throw c.failure; },
	};
	const local = await localModel(() => c, model);
	c.model = local.model;
	const target = { id: c.model, name: "Fixture", reasoning: true, input: ["text", "image"], contextWindow: 131072, maxTokens: 16384 };
	const models = { providers: { fixture: { api: "anthropic-messages", baseUrl: local.baseUrl, apiKey: local.apiKey, models: [target] } } };
	const options = { clientId, timeout: 20000, check: c.check, observe(msg) {
		for (const m of msg.state?.messages ?? msg.appended ?? []) {
			if (m.role === "toolResult" && m.toolCallId) tools.set(m.toolCallId, m.toolName + (m.isError ? " (error)" : ""));
		}
	} };
	let server, ui, env;
	async function stop() {
		for (const wire of clients) wire.close();
		clients.clear();
		try { await ui?.close(); }
		finally { await server?.stop(); ui = server = undefined; }
	}
	async function connect(extra) {
		const wire = await connectWorkbench(server.port, { ...options, ...extra });
		clients.add(wire);
		return wire;
	}
	async function start({ entry = "chat", lang = "en", theme, settings, cycleModels = false, port, overrides } = {}) {
		if (!env) {
			if (cycleModels) models.providers.fixture.models.push({ ...target, id: c.model + "-second", name: "Alternate fixture" });
			env = testEnv({ ...profileEnv(data, { models, home, settings }), PI_WEB_CWD: cwd, ...overrides });
		}
		server ??= await startIsolatedHarness({ env, ...(desktop && { desktopClientId: clientId, embeddedBrowser: true }), ...(port && { nextPort: () => port }) });
		c.url = "http://127.0.0.1:" + server.port;
		if (browser) {
			const { openBrowser } = await import("./pi-browser.mjs");
			c.browser = ui = await openBrowser(c.url, { ...options, theme }, lang);
			c.wire = ui.wire;
		} else c.wire = await connect(entry === "wiki" ? { wikiCwd: cwd } : {});
		await c.wire.ready();
		return c.wire;
	}
	Object.assign(c, { start, connect,
		desktopIpc() { assert(desktop); return server.child; },
		crashHost() {
			assert(server?.child?.pid && server.child.exitCode === null && server.child.signalCode === null);
			assert(server.child.kill("SIGKILL"));
		},
		async restart(whileOffline, options) {
		const port = server.port;
		await stop();
		if (whileOffline) await whileOffline();
		return start({ ...options, port: whileOffline ? port : undefined });
	} });
	try {
		await Promise.all([cwd, profile].map(dir => mkdir(dir, { recursive: true, mode: 0o700 })));
		await run(c);
		c.check();
		if (noRequests) assert.equal(requests.length, 0);
		else assert(requests.length, "Expected a loopback model request");
		console.log("PASS", name, requests.length, "loopback requests", [...tools.values()], evidence);
	} catch (error) {
		const state = c.wire?.state;
		console.error({ name, requests: requests.length, error: state?.errorMessage,
			notices: c.wire?.events.filter(msg => msg.type === "notice").slice(-3),
			roles: state?.messages.map(m => m.role), logs: server?.logs.slice(-750) });
		throw error;
	} finally {
		try { await stop(); }
		finally { await local.close(); await rm(root, { recursive: true, force: true, maxRetries: 8 }); }
	}
}
