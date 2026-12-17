import { writeProfile } from "./lib/omp-profile.mjs";
// Pinned local OMP + real SSH transport; the SSH fixture has no Pi or model credentials.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ssh2 from "ssh2";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { portUp } from "./lib/port-utils.mjs";
import { testEnv, scrubHostEnv } from "./lib/test-env.mjs";

const cache = process.env.PI_WEB_OMP_CACHE_DIR ?? join(tmpdir(), "pi-harness-test-omp");
scrubHostEnv();
process.env.PI_WEB_OMP_CACHE_DIR = cache;
const { ensureOmp } = await import("#omp-runtime");
await ensureOmp(cache);
const port = 9232, modelPort = 9233;
for (const portNumber of [port, modelPort]) assert.equal(await portUp(portNumber), false);
const root = mkdtempSync(join(tmpdir(), "pi-node-agent-")), ordinaryHome = join(root, "local-home"), remoteDir = join(root, "ssh-node");
mkdirSync(remoteDir);
process.env.PI_WEB_OMP_HOME = ordinaryHome;
const { NodeWorkbench } = await import("../dist/server/node-workbench.js");
const { nodeCommand, runNodeCommand } = await import("../dist/server/node-command.js");
const { NodeAgent } = await import("../dist/server/node-agent.js");
const models = { providers: { local: { api: "openai-completions", baseUrl: `http://127.0.0.1:${modelPort}/v1`, apiKey: "local-only-secret", models: [{ id: "test", name: "Local fixture", input: ["text"], contextWindow: 32000, maxTokens: 4096 }, { id: "other", name: "Other fixture", input: ["text"], contextWindow: 32000, maxTokens: 4096 }] } } };
const agentDir = writeProfile(ordinaryHome, models);
const sshHome = join(root, "data", "omp", "profiles", "ssh");
writeProfile(sshHome, models, { modelRoles: { default: "local/test" },
	model: { toolCallLoopGuard: { enabled: false } }, retry: { enabled: true, modelFallback: false, baseDelayMs: 200 } });
mkdirSync(join(agentDir, "extensions"));
writeFileSync(join(agentDir, "extensions", "must-not-load.ts"), 'throw new Error("local extensions must not load in node sessions");');
writeFileSync(join(agentDir, "AGENTS.md"), "LOCAL_CONTEXT_MUST_NOT_LEAK");
writeFileSync(join(agentDir, "APPEND_SYSTEM.md"), "LOCAL_APPEND_MUST_NOT_LEAK");
let requests = 0, blockedStat = false, retryFailures = 1;
const model = createServer(async (req, res) => {
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: ["test", "other"].map(id => ({ id, object: "model" })) })); return; }
	let body = ""; for await (const chunk of req) body += chunk;
	const payload = JSON.parse(body);
	if (payload.messages.some(m => JSON.stringify(m.content).includes("What is 17 times 23?"))) {
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end('data: {"id":"probe","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"391"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); return;
	}
	requests++;
	assert.equal(req.headers.authorization, "Bearer local-only-secret");
	const latestUser = payload.messages.findLastIndex(message => message.role === "user");
	const scenario = JSON.stringify(payload.messages[latestUser]?.content).match(/sequence (errors|steps|misses|retry)/)?.[1];
	const completed = payload.messages.slice(latestUser + 1).filter(message => message.role === "tool").length;
	const threshold = scenario === "steps" ? 4 : scenario === "misses" ? 3 : 2;
	const reached = !!scenario && completed >= threshold;
	assert.deepEqual((payload.tools ?? []).map(tool => tool.function.name.replace(/^_/, "")).sort(), ["remote_command", "remote_read", "remote_write"], JSON.stringify({ request: requests, scenario, completed, roles: payload.messages.map(message => message.role) }));
	assert(!payload.tools.some(t => t.function.parameters.properties?.diagnosticGoal));
	assert(!JSON.stringify(payload.messages).includes("SSH diagnosis checkpoint"));
	assert(!JSON.stringify(payload.messages).includes("LOCAL_CONTEXT_MUST_NOT_LEAK"));
	assert(!JSON.stringify(payload.messages).includes("LOCAL_APPEND_MUST_NOT_LEAK"));
	if (scenario === "retry" && reached && retryFailures > 0) {
		retryFailures--;
		res.writeHead(529, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: { message: "fixture overload", type: "server_error" } }));
		return;
	}
	res.writeHead(200, { "content-type": "text/event-stream" });
	const send = (delta, reason = null) => res.write(`data: ${JSON.stringify({ id: "local", object: "chat.completion.chunk", model: payload.model, choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`);
	const last = payload.messages.at(-1), text = JSON.stringify(last.content);
	let tool;
	if (last.role === "user" && text.includes("remote diagnostics")) tool = { name: "remote_command", arguments: { command: "create-proof" } };
	if (last.role === "user" && text.includes("remote status")) tool = { name: "remote_command", arguments: { command: "systemctl status nginx --no-pager" } };
	if (last.role === "user" && text.includes("remote write")) tool = { name: "remote_write", arguments: { path: "/srv/ops/proof.txt", text: "written on SSH node" } };
	if (last.role === "user" && text.includes("remote read")) tool = { name: "remote_read", arguments: { path: "/srv/ops/proof.txt" } };
	if (last.role === "user" && text.includes("blocked read")) tool = { name: "remote_read", arguments: { path: "/srv/ops/blocked" } };
	if (last.role === "user" && text.includes("long command")) tool = { name: "remote_command", arguments: { command: "wait-until-aborted" } };
	if (scenario && !reached) {
		tool = scenario === "errors" || scenario === "retry" ? { name: "remote_read", arguments: { path: "/missing" } }
			: { name: "remote_command", arguments: { command: scenario === "steps" || completed === 1 ? "pwd" : `grep no-match /log${completed}` } };
	}
	if (tool) {
		send({ tool_calls: [{ index: 0, id: `ssh-tool-${requests}`, type: "function", function: { name: payload.tools.find(t => t.function.name.replace(/^_/, "") === tool.name).function.name, arguments: JSON.stringify(tool.arguments) } }] });
		send({}, "tool_calls"); res.end("data: [DONE]\n\n"); return;
	}
	send({ content: "节点 " });
	await new Promise(resolve => setTimeout(resolve, text.includes("slow request") ? 1500 : 100));
	send({ content: "agent reply" }); send({}, "stop"); res.end("data: [DONE]\n\n");
});
await new Promise(resolve => model.listen(modelPort, "127.0.0.1", resolve));
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" });
const clients = new Set(), commands = [], stopped = [], children = new Set(), focusReports = [];
const remoteFiles = new Map();
const ssh = new ssh2.Server({ hostKeys: [key] }, client => {
	clients.add(client); client.on("error", () => {}); client.on("close", () => clients.delete(client));
	client.on("authentication", context => context.method === "password" && context.username === "tester" && context.password === "ssh-only-secret" ? context.accept() : context.reject());
	client.on("ready", () => client.on("session", accept => {
		const session = accept(); let execStream, child;
		session.on("pty", acceptPty => acceptPty());
		session.on("shell", acceptShell => {
			const stream = acceptShell(); let marker = "", waiting = false, manualLine = "";
			stream.write("SSH fixture (no pi installed)\r\n77 updates can be applied\r\n");
			stream.on("data", data => {
				const input = data.toString().replace(/\x1b\[[IO]/g, report => { focusReports.push(report); return ""; });
				if (!input) return;
				if (input.includes("__pi_prompt=")) { marker = "\x1b]133;A;" + input.match(/133;A;([a-f0-9-]+)/)[1] + "\x07"; stream.write(`tester$ ${marker}\x1b[?1004h`); return; }
				if (input === "\x03") { stopped.push("INT"); waiting = false; stream.write(`^C\r\ntester$ ${marker}`); return; }
				if (waiting) return;
				const end = input.match(/(__PI_DONE_[a-f0-9]+__)/)?.[1];
				if (!end) {
					manualLine += input; stream.write(input);
					if (/[\r\n]$/.test(manualLine)) { stream.write(`\r\nmanual-pwd-done\r\ntester$ ${marker}`); manualLine = ""; }
					return;
				}
				commands.push(input);
				stream.write(`\r\n${input.match(/__PI_BEGIN_[a-f0-9]+__/)[0]}\r\n`);
				if (input.includes("wait-until-aborted")) { waiting = true; return; }
				if (input.includes("grep no-match")) { stream.write(`\r\n${end}:1\r\ntester$ ${marker}`); return; }
				if (input.includes("create-proof")) {
					child = spawn(process.execPath, ["-e", 'require("fs").writeFileSync("remote-command-proof.txt", "SSH process executed"); console.log("SSH process executed")'], { cwd: remoteDir, stdio: ["ignore", "pipe", "pipe"] });
					children.add(child); child.stdout.pipe(stream, { end: false }); child.stderr.pipe(stream, { end: false });
					child.on("exit", code => { children.delete(child); stream.write(`\r\n${end}:${code ?? 1}\r\ntester$ ${marker}`); });
					stream.on("close", () => child?.kill()); return;
				}
				stream.write(`read-only output\r\n${end}:0\r\ntester$ ${marker}`);
			});
		});
		session.on("signal", (acceptSignal, _reject, info) => { stopped.push(info.name); child?.kill(); execStream?.exit(143); execStream?.end(); acceptSignal?.(); });
		session.on("exec", (acceptExec, _reject, info) => {
			commands.push(info.command); const stream = acceptExec(); execStream = stream;
			if (info.command === nodeCommand("/srv/ops", "wait-until-aborted")) return;
			if (info.command === nodeCommand("/srv/ops", "large-output")) { stream.write("x".repeat(90000)); stream.exit(0); stream.end(); return; }
			if (info.command === nodeCommand("/srv/ops", "create-proof")) {
				// Execute only the fixture program on the server side, portable to Windows runners.
				child = spawn(process.execPath, ["-e", 'require("fs").writeFileSync("remote-command-proof.txt", "SSH process executed"); console.log("SSH process executed")'], { cwd: remoteDir, stdio: ["ignore", "pipe", "pipe"] });
				children.add(child); child.stdout.pipe(stream, { end: false }); child.stderr.pipe(stream.stderr, { end: false });
				child.on("exit", code => { children.delete(child); stream.exit(code ?? 1); stream.end(); });
				stream.on("close", () => child?.kill()); return;
			}
			stream.stderr.write("command unavailable; no pi installed"); stream.exit(127); stream.end();
		});
		session.on("sftp", acceptSftp => {
			const sftp = acceptSftp(), handles = new Map(); let seq = 0;
			sftp.on("STAT", (id, path) => { if (path === "/srv/ops/blocked") { blockedStat = true; return; } remoteFiles.has(path) ? sftp.attrs(id, { mode: 0o100644, size: remoteFiles.get(path).length }) : sftp.status(id, 2); });
			sftp.on("OPEN", (id, path, flags) => { if (flags & 2) remoteFiles.set(path, Buffer.alloc(0)); if (!remoteFiles.has(path)) return sftp.status(id, 2); const handle = Buffer.from(String(++seq)); handles.set(handle.toString(), path); sftp.handle(id, handle); });
			sftp.on("WRITE", (id, handle, offset, data) => { const path = handles.get(handle.toString()), old = remoteFiles.get(path), buf = Buffer.alloc(Math.max(old.length, offset + data.length)); old.copy(buf); data.copy(buf, offset); remoteFiles.set(path, buf); sftp.status(id, 0); });
			sftp.on("READ", (id, handle, offset, size) => { const buf = remoteFiles.get(handles.get(handle.toString())).subarray(offset, offset + size); if (buf.length) sftp.data(id, buf); else sftp.status(id, 1); });
			sftp.on("CLOSE", (id, handle) => { handles.delete(handle.toString()); sftp.status(id, 0); });
		});
	}));
});
await new Promise(resolve => ssh.listen(port, "127.0.0.1", resolve));
let web, browser;
const service = new NodeWorkbench(join(root, "data")), wire = [];
service.attach("a", message => wire.push(message));
const call = async (action, nodeId, payload = {}, conversationId, client = "a") => {
	const id = crypto.randomUUID();
	await service.handle(client, { type: "node_request", action, nodeId, payload, conversationId, requestId: id });
	return wire.findLast(message => message.requestId === id && ["result", "failure"].includes(message.event));
};
const waitFor = async predicate => { for (let i = 0; i < 500; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error("Timed out waiting for local node agent event"); };
try {
	const created = await call("save", undefined, { name: "Remote", host: "127.0.0.1", port, username: "tester", auth: "password", secret: "ssh-only-secret", defaultDir: "/srv/ops" });
	const nodeId = created.data.id;
	await call("connect", nodeId);
	const fingerprint = wire.findLast(m => m.event === "trust_required").data.fingerprint;
	assert.equal((await call("trust", nodeId, { fingerprint })).event, "result");
	const connection = service.connections.values().next().value, agent = connection.agent;
	assert.equal(agent?.snapshot().phase, "ready", "SSH connection must make local Agent Chat ready without agent_start or remote Pi");
	assert.equal(agent.snapshot().model.provider, "local");
	assert.equal(requests, 0); assert.equal(commands.length, 0);
	const native = (await agent.session.transport.request("get_state")).data;
	assert.deepEqual(native.dumpTools.map(t => t.name).sort(), ["remote_command", "remote_read", "remote_write"]);
	assert.equal(native.sessionId, agent.snapshot().sessionId);
	const agentId = agent.id;
	assert.equal((await call("agent_start", nodeId, {}, "stale")).event, "failure");
	assert.equal((await call("agent_prompt", nodeId, { text: "wrong instance" }, "stale")).event, "failure");
	service.attach("b", message => wire.push(message));
	assert.equal((await call("agent_prompt", nodeId, { text: "wrong client" }, agentId, "b")).event, "failure");
	assert.equal((await call("agent_prompt", nodeId, { text: "hello node" }, agentId)).event, "result");
	await waitFor(() => wire.some(m => m.event === "agent_state" && m.data.agent.streamingMessage?.content.some(b => b.text?.includes("节点"))));
	await waitFor(() => !agent.snapshot().running);
	assert(agent.snapshot().messages.some(m => m.role === "assistant"));
	for (const text of ["remote diagnostics", "remote write", "remote read"]) {
		assert.equal((await call("agent_prompt", nodeId, { text }, agentId)).event, "result");
		if (text !== "remote read") {
			await waitFor(() => agent.snapshot().dialogs.length > 0);
			assert.equal((await call("agent_dialog", nodeId, { id: agent.snapshot().dialogs[0].id, confirmed: true, remember: true }, agentId)).event, "result");
		}
		await waitFor(() => !agent.snapshot().running);
	}
	for (const scenario of ["steps", "misses", "errors"]) {
		const before = requests;
		assert.equal((await call("agent_prompt", nodeId, { text: `sequence ${scenario}` }, agentId)).event, "result");
		await waitFor(() => !agent.snapshot().running);
		assert.equal(requests - before, scenario === "steps" ? 5 : scenario === "misses" ? 4 : 3);
	}
	const beforeRetry = requests;
	assert.equal((await call("agent_prompt", nodeId, { text: "sequence retry" }, agentId)).event, "result");
	await waitFor(() => !agent.snapshot().running);
	assert.equal(requests - beforeRetry, 4, "native retry must preserve the restricted inventory and not rerun earlier tools");
	assert.equal(retryFailures, 0);
	const beforeRead = wire.length;
	assert.equal((await call("agent_prompt", nodeId, { text: "remote status" }, agentId)).event, "result");
	await waitFor(() => !agent.snapshot().running);
	assert(commands.some(command => command.includes("systemctl status nginx --no-pager")));
	assert(!wire.slice(beforeRead).some(message => message.data?.agent?.dialogs?.length), "read-only status must not ask for approval");
	const beforeRepeat = commands.length;
	assert.equal((await call("agent_prompt", nodeId, { text: "remote diagnostics" }, agentId)).event, "result");
	await waitFor(() => agent.snapshot().dialogs.length > 0);
	assert.equal(commands.length, beforeRepeat, "a previous remember request cannot authorize another mutation");
	assert.equal(agent.snapshot().dialogs[0].commandFamily, undefined);
	await call("agent_dialog", nodeId, { id: agent.snapshot().dialogs[0].id, cancelled: true }, agentId);
	await waitFor(() => !agent.snapshot().running);
	assert.equal(commands.length, beforeRepeat, "denied operation must not reach SSH");
	assert.equal(readFileSync(join(remoteDir, "remote-command-proof.txt"), "utf8"), "SSH process executed");
	assert.equal(remoteFiles.get("/srv/ops/proof.txt").toString(), "written on SSH node");
	assert(agent.snapshot().messages.some(m => m.role === "toolResult" && m.toolName === "remote_read" && JSON.stringify(m.content).includes("written on SSH node")));
	assert(!existsSync(resolve("remote-command-proof.txt")));
	assert(!JSON.stringify(wire).includes("local-only-secret"));
	assert(!JSON.stringify(commands).includes("local-only-secret"));
	assert(commands.every(command => !command.includes("pi --mode rpc")));
	assert.equal((await call("agent_model", nodeId, { provider: "local", modelId: "other" }, agentId)).event, "result");
	assert.equal(agent.snapshot().model.id, "other");
	const session = agent.session;
	assert.equal((await call("agent_start", nodeId, {}, agentId)).event, "result");
	assert.equal(agent.session, session, "checking a configured SSH agent must not restart it");
	assert.equal(agent.snapshot().model.id, "other");
	assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "models.yml"))), models, "SSH switching preserves the ordinary model profile");
	const second = await call("save", undefined, { name: "Second", host: "127.0.0.1", port, username: "tester", auth: "password", secret: "ssh-only-secret", defaultDir: "/srv/ops" });
	const secondId = second.data.id;
	assert.equal((await call("trust", secondId, { fingerprint })).event, "result");
	assert.equal((await call("agent_prompt", secondId, { text: "wrong node" }, agentId)).event, "failure");
	const secondAgent = [...service.connections.values()].find(c => c.nodeId === secondId).agent;
	assert.equal(secondAgent.snapshot().messages.length, 0);
	await call("disconnect", secondId);
	const restored = []; const detach = service.attach("a", m => restored.push(m));
	assert.equal(restored[0].data.connections[0].agent.id, agentId); detach();
	// Make the restricted OMP profile authoritative for a new session.
	writeProfile(sshHome, models, { modelRoles: { default: "local/test" } });
	assert.equal((await call("agent_new", nodeId, {}, agentId)).event, "result");
	assert.equal(agent.snapshot().messages.length, 0);
	// #74: a reopened agent must stay in the new conversation until its first reply is written.
	const reopened = new NodeAgent(agent.sessionDir, "/srv/ops", { command: async () => { throw new Error("unused"); }, read: async () => "", write: async () => {} }, () => {}, join(root, "data"));
	await assert.rejects(reopened.start(), /exclusive OMP session ownership/);
	assert.equal(reopened.snapshot().messages.length, 0);
	await reopened.close();
	assert.equal(agent.snapshot().model.id, "test", "new sessions must use the SSH OMP profile");
	assert.equal((await call("agent_prompt", nodeId, { text: "slow request" }, agentId)).event, "result");
	await waitFor(() => agent.snapshot().running);
	assert.equal(service.activeAgents(), 1);
	assert.equal((await call("agent_prompt", nodeId, { text: "queued request", queue: "followUp" }, agentId)).event, "result");
	await waitFor(() => !agent.snapshot().running);
	assert(agent.snapshot().messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("queued request")));
	assert.equal((await call("agent_prompt", nodeId, { text: "long command" }, agentId)).event, "result");
	await waitFor(() => agent.snapshot().dialogs.length > 0);
	await call("agent_dialog", nodeId, { id: agent.snapshot().dialogs[0].id, confirmed: true }, agentId);
	await waitFor(() => commands.some(c => c.includes("wait-until-aborted")));
	const sharedTerminal = connection.terminals.values().next().value;
	assert(sharedTerminal.busy);
	const lockedRequest = crypto.randomUUID();
	await service.handle("a", { type: "node_request", action: "terminal_input", requestId: lockedRequest, nodeId, terminalId: sharedTerminal.id, conversationId: sharedTerminal.conversationId, payload: { data: "must-not-execute\n" } });
	assert.equal(wire.findLast(m => m.requestId === lockedRequest).event, "failure");
	assert.equal((await call("agent_abort", nodeId, {}, agentId)).event, "result");
	await waitFor(() => !agent.snapshot().running);
	await waitFor(() => stopped.includes("INT"));
	assert.equal((await call("agent_prompt", nodeId, { text: "blocked read" }, agentId)).event, "result");
	await waitFor(() => blockedStat);
	assert.equal((await call("agent_abort", nodeId, {}, agentId)).event, "result");
	await waitFor(() => !agent.snapshot().running);
	await assert.rejects(runNodeCommand(connection.client, "/srv/ops", "wait-until-aborted", 1), /timed out/);
	await assert.rejects(runNodeCommand(connection.client, "/srv/ops", "not-a-command", 2), /exit: 127/);
	const large = await runNodeCommand(connection.client, "/srv/ops", "large-output", 2); assert(large.includes("输出已截断")); assert(large.length < 66000);
	const count = agent.snapshot().messages.length;
	await call("disconnect", nodeId);
	assert.equal((await call("agent_prompt", nodeId, { text: "after disconnect" }, agentId)).event, "failure");
	assert.equal((await call("connect", nodeId)).event, "result");
	const reconnected = service.connections.values().next().value.agent;
	assert.notEqual(reconnected.id, agentId); assert.equal(reconnected.snapshot().messages.length, count);
	await call("disconnect", nodeId);
	assert.throws(() => nodeCommand("/safe\nwhoami", "pwd"));
	console.log("PASS local node agent: automatic readiness, model/tool isolation, SSH commands/SFTP, streaming, queue, abort, timeout, reconnect/history");
	if (process.argv.includes("--browser")) {
		assert.equal(await portUp(9234), false);
		web = spawn(process.execPath, [resolve("dist/server/index.js")], { env: { ...testEnv(), PI_WEB_OMP_CACHE_DIR: cache, PI_WEB_OMP_HOME: ordinaryHome, PORT: "9234", PI_WEB_TOKEN: "", PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data") }, stdio: "ignore" });
		for (let i = 0; i < 100 && !await portUp(9234); i++) await new Promise(resolve => setTimeout(resolve, 100));
		browser = await chromium.launch({ executablePath: CHROME_PATH });
		const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
		const errors = []; page.on("pageerror", error => errors.push(error.message)); page.on("dialog", dialog => dialog.accept());
		await page.goto("http://127.0.0.1:9234");
		const closeSetup = page.locator(".setup-modal .modal-head > button");
		await page.addLocatorHandler(closeSetup, () => closeSetup.click());
		await page.locator('[data-nav-id="nodes"]').click();
		await page.locator(".node-item", { hasText: "Remote" }).locator("button").first().click();
		const before = requests;
		await page.getByRole("button", { name: "打开工作台", exact: true }).click();
		await page.locator(".node-connection-tabs button", { hasText: "断开" }).waitFor();
		const input = page.getByRole("textbox", { name: "让 Agent 在此节点执行任务…", exact: true });
		await input.waitFor();
		await page.locator(".node-agent-input .dropdown", { hasText: "Local fixture" }).waitFor();
		const modelButton = page.locator(".node-agent-input .dropdown > .chip");
		await modelButton.press("ArrowDown");
		await page.locator('.assistant-models [aria-current="true"]:focus').waitFor();
		await page.keyboard.press("End");
		assert(await page.locator(".assistant-model-setup:focus").count(), "model setup is keyboard accessible");
		await page.keyboard.press("Escape");
		assert(await modelButton.evaluate(el => el === document.activeElement));
		assert.equal(requests, before, "connecting must not make a model request");
		assert.equal(await page.getByText("npm install -g @earendil-works/pi-coding-agent@1.0.4", { exact: true }).count(), 0);
		// Actual xterm focus reporting must not leave a completed manual command busy.
		await page.locator(".node-xterm:visible").click();
		await page.keyboard.type("pwd"); await page.keyboard.press("Enter");
		await page.locator(".node-xterm .xterm-rows", { hasText: "manual-pwd-done" }).waitFor();
		const reportCount = focusReports.length;
		await input.click();
		await waitFor(() => focusReports.slice(reportCount).includes("\x1b[O"));
		const commandCount = commands.length;
		await input.fill("remote diagnostics"); await input.press("Enter");
		await page.locator(".node-agent-dialog pre", { hasText: "create-proof" }).waitFor();
		assert.equal(await page.locator('.node-agent-dialog input[type="checkbox"]').count(), 0, "state-changing commands cannot grant a command family");
		await page.locator('.node-agent-dialog button[type="submit"]').click();
		await page.locator(".node-agent-message.assistant", { hasText: "agent reply" }).waitFor();
		await waitFor(() => commands.length > commandCount);
		assert(!await page.locator(".node-agent-container").innerText().then(text => text.includes("手动终端正忙")));
		assert.equal(await input.inputValue(), "");
		await page.getByRole("button", { name: "在终端中查看" }).click();
		assert.equal(await page.locator(".node-terminal-welcome[open]").count(), 0);
		assert(await page.locator(".node-login-alerts").innerText().then(text => text.includes("77 updates")));
		await input.fill("draft for this node");
		await page.locator(".node-xterm:visible").waitFor();
		const terminalBox = await page.locator(".node-manual-workbench").boundingBox(), agentBox = await page.locator(".node-agent-container").boundingBox();
		assert(terminalBox.x + terminalBox.width <= agentBox.x + 1);
		mkdirSync("tests/scratch", { recursive: true });
		await page.locator(".node-connected").screenshot({ path: "tests/scratch/node-agent-workbench.png" });
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator(".node-connected").screenshot({ path: "tests/scratch/node-agent-mobile.png" });
		assert(await input.isVisible()); assert.equal(await input.inputValue(), "draft for this node"); assert.deepEqual(errors, []);
		console.log("PASS node browser: connect-to-chat without remote install/start, model/send, simultaneous panes, narrow layout");
	}
} finally {
	await browser?.close(); if (web) { web.kill("SIGTERM"); if (web.exitCode === null) await new Promise(resolve => web.once("exit", resolve)); }
	await service.dispose(); for (const child of children) child.kill(); for (const client of clients) client.end();
	await new Promise(resolve => ssh.close(resolve)); model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
	rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
