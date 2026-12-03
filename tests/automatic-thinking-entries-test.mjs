// Four entry points in one service, one real SSH connection, no remote commands.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import ssh2 from "ssh2";
import WebSocket from "ws";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-thinking-entries-"));
const agentDir = join(root, "agent"),
	wikiRoot = join(root, "wiki");
mkdirSync(agentDir);
mkdirSync(wikiRoot);
const requests = [],
	clients = [],
	sockets = [];
let gate = Promise.withResolvers(),
	harness,
	browser;
const ssh = new ssh2.Server(
	{
		hostKeys: [generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" })],
	},
	(client) => {
		clients.push(client);
		client.on("error", () => {});
		client.on("authentication", (ctx) =>
			ctx.method === "password" && ctx.password === "local-test" ? ctx.accept() : ctx.reject(),
		);
	},
);
const http = createServer(async (req, res) => {
	let raw = "";
	for await (const chunk of req) raw += chunk;
	const body = JSON.parse(raw);
	requests.push(body);
	await gate.promise;
	res.writeHead(200, { "content-type": "text/event-stream" });
	for (const choice of [
		{ delta: { content: "done" }, finish_reason: null },
		{ delta: {}, finish_reason: "stop" },
	])
		res.write(`data: ${JSON.stringify({ id: "m", choices: [{ index: 0, ...choice }] })}\n\n`);
	res.end("data: [DONE]\n\n");
});
async function until(read, label) {
	const deadline = Date.now() + 15000;
	while (Date.now() < deadline) {
		const result = read();
		if (result) return result;
		await sleep(20);
	}
	throw Error(`Timed out waiting for ${label}`);
}
async function connect(id, wikiCwd) {
	const ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	sockets.push(ws);
	const client = { events: [], send: (msg) => ws.send(JSON.stringify(msg)) };
	ws.on("message", (raw) => {
		const m = JSON.parse(raw);
		client.events.push(m);
		if (m.type === "snapshot") client.state = m.state;
		if (m.type === "snapshot_delta")
			client.state = { ...client.state, ...m.state, messages: client.state.messages.concat(m.appended) };
		if (m.type === "node_event" && m.event === "agent_state") client.node = m.data.agent;
		if (m.type === "playground_chat_state") client.pg = m.state;
	});
	await once(ws, "open");
	client.send({ type: "hello", clientId: id, wikiCwd });
	await until(() => client.state && !client.state.tree?.verifying, "session ready");
	return client;
}
try {
	const port = await listenIsolated(http),
		sshPort = await listenIsolated(ssh);
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fixture: {
					api: "openai-completions",
					baseUrl: `http://127.0.0.1:${port}`,
					apiKey: "fixture",
					models: [
						{
							id: "alpha",
							reasoning: true,
							compat: { supportsReasoningEffort: true },
							contextWindow: 64000,
							maxTokens: 4096,
						},
					],
				},
			},
		}),
	);
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({
			defaultProvider: "fixture",
			defaultModel: "alpha",
			defaultThinkingLevel: "medium",
			cacheWarming: "off",
			retry: { enabled: false },
		}),
	);
	harness = await startIsolatedHarness({
		env: {
			HOME: root,
			USERPROFILE: root,
			PI_WEB_DATA_DIR: join(root, "data"),
			PI_WEB_CWD: root,
			PI_CODING_AGENT_DIR: agentDir,
		},
	});
	const main = await connect("thinking-normal"),
		wiki = await connect("thinking-wiki", wikiRoot);
	assert(wiki.state.wiki);
	let nodeId;
	const nodeCall = async (action, payload = {}, conversationId) => {
		const requestId = randomUUID();
		main.send({ type: "node_request", action, payload, nodeId, requestId, conversationId });
		return until(
			() =>
				main.events.find(
					(m) => m.type === "node_event" && m.requestId === requestId && ["result", "failure"].includes(m.event),
				),
			action,
		);
	};
	nodeId = (
		await nodeCall("save", {
			name: "Local",
			host: "127.0.0.1",
			port: sshPort,
			username: "tester",
			auth: "password",
			secret: "local-test",
			persist: false,
			defaultDir: "/tmp",
		})
	).data.id;
	await nodeCall("connect");
	const trust = await until(() => main.events.find((m) => m.event === "trust_required"), "SSH trust");
	assert.equal((await nodeCall("trust", { fingerprint: trust.data.fingerprint })).event, "result");
	await until(() => main.node?.phase === "ready", "SSH agent");
	const pg = (action, extras = {}) =>
		main.send({ type: "playground_chat", action, conversationId: main.pg?.id, requestId: randomUUID(), ...extras });
	pg("open", { model: { provider: "fixture", id: "alpha" } });
	await until(() => main.pg, "Playground open");
	main.send({ type: "set_thinking_mode", mode: "high" });
	const states = () => [main.state, wiki.state, main.node, main.pg];
	await until(
		() => states().every((s) => s.thinkingStatus?.mode === "fixed" && s.thinkingStatus.level === "high"),
		"all four fixed labels",
	);
	function submit(batch) {
		for (const [key, c] of [
			["normal", main],
			["wiki", wiki],
		])
			c.send({ type: "prompt", text: `only-${key}-${batch}`, requestId: randomUUID() });
		pg("send", {
			text: `only-playground-${batch}`,
			context: { code: "print(1)", parameters: "", output: "", partial: false, stale: false, truncated: false },
		});
		return nodeCall("agent_prompt", { text: `only-node-${batch}` }, main.node.id);
	}
	for (const [index, level] of ["high", "low"].entries()) {
		gate = Promise.withResolvers();
		const node = submit(index);
		await until(() => requests.length === (index + 1) * 4, `four concurrent ${level} requests`);
		for (const body of requests.slice(-4)) {
			assert.equal(body.reasoning_effort, level);
			const json = JSON.stringify(body.messages);
			const owners = ["normal", "wiki", "playground", "node"].filter((k) => json.includes(`only-${k}-${index}`));
			assert.equal(owners.length, 1);
			const names = body.tools?.map((t) => t.function.name).sort() ?? [];
			if (owners[0] === "node") assert.deepEqual(names, ["remote_command", "remote_read", "remote_write"]);
			if (owners[0] === "playground") assert.deepEqual(names, ["propose_playground_code"]);
			if (owners[0] === "wiki") assert(!names.includes("engineering_todo"));
		}
		if (index === 0) {
			main.send({ type: "set_thinking_mode", mode: "low" });
			await until(
				() => main.events.some((e) => e.type === "settings_state" && e.settings.thinkingMode === "low"),
				"service mode saved",
			);
			assert(
				states().every((s) => s.thinkingStatus.level === "high"),
				"in-flight requests retain their sent effort",
			);
		}
		gate.resolve();
		assert.equal((await node).event, "result");
		await until(
			() =>
				states().every(
					(s) =>
						s.messages.filter((m) => m.role === "assistant" && m.thinkingLevel === level).length === 1 &&
						!(s.isStreaming ?? s.running),
				),
			"four persisted message levels",
		);
	}
	browser = await chromium.launch({ executablePath: CHROME_PATH || chromium.executablePath() });
	for (const [locale, width, label, settings, advanced] of [
		["zh", 390, "固定 · 低", "设置", "高级设置"],
		["en", 1280, "Fixed · Low", "Settings", "Advanced settings"],
	]) {
		const context = await browser.newContext({ viewport: { width, height: 900 } });
		await context.addInitScript((lang) => {
			localStorage.setItem("pi-harness:lang", lang);
			sessionStorage.setItem("pi-web-client-id", "thinking-normal");
		}, locale);
		const page = await context.newPage();
		await page.goto(`http://127.0.0.1:${harness.port}`);
		for (const level of ["high", "low"]) {
			await page.locator(`.msg-assistant .msg-role[title="alpha · ${level}"]:visible`).first().waitFor();
		}
		await page.locator(".thinking-level-label:visible").filter({ hasText: label }).first().waitFor();
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (width > 1000) {
			await page.getByRole("button", { name: settings, exact: true }).first().click();
			await page.getByText("All settings", { exact: true }).click();
			await page.getByRole("button", { name: advanced, exact: true }).click();
			assert.equal(await page.locator(".settings-modal select").inputValue(), "low");
			await page.locator(".settings-modal select").selectOption("auto");
			await until(
				() => main.events.some((e) => e.type === "settings_state" && e.settings.thinkingMode === "auto"),
				"browser saved service setting",
			);
		}
		await context.close();
	}
	console.log(
		"PASS concurrent normal / Wiki / SSH / Playground requests, in-flight isolation, settings protocol, zh/en and 390px UI",
	);
} finally {
	gate.resolve();
	await browser?.close();
	for (const ws of sockets) ws.close();
	await harness?.stop();
	for (const client of clients) client.end();
	ssh.close();
	http.closeAllConnections();
	await new Promise((resolve) => http.close(resolve));
	rmSync(root, { recursive: true, force: true });
}
