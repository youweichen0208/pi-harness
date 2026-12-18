/**
 * delete_session vs. terminal ownership.
 *
 * Terminals belong to the PROJECT WORKSPACE, not to a conversation, so deleting
 * a chat is pure session bookkeeping and must never disturb a running shell.
 * Rules under test:
 *   1. a LIVE terminal survives deleting the background session that created it
 *      — no warning, no 15s confirm window, PTY still running and echoing;
 *   2. a LIVE terminal also survives deleting the ACTIVE session (the server
 *      still leaves it first, but only the runtime/transcript goes away);
 *   3. deleting the last conversation of a project keeps its terminals: coming
 *      back to that project lists them again and they are still running;
 *   4. an EXITED terminal keeps its scrollback and never blocks anything.
 *
 * Usage: npm run build && node tests/delete-session-terminal-test.mjs
 */
import assert from "node:assert/strict";
import { installPtyProbe, probeCommand, probeOutput } from "./lib/terminal-probe.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { seedHistory } from "./lib/pi-history-fixture.mjs";
import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";

const base = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-web-delete-session-")));
const workdir = join(base, "work");
const soloDir = join(base, "solo");
for (const dir of [workdir, soloDir]) {
	mkdirSync(dir, { recursive: true });
	installPtyProbe(dir);
}
const { env, chats } = seedHistory(base, "delete-session-terminal-test", [
	[workdir, "FIRST_TERMINAL_SESSION"], [workdir, "SECOND_TERMINAL_SESSION"], [soloDir, "SOLO_SESSION"],
].map(([cwd, content]) => ({ cwd, messages: [{ role: "user", content, timestamp: Date.now() }] })));
const [sessionA, sessionB, sessionD] = chats.map(c => c.file);
const server = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: workdir } });

class Client {
	constructor(ws) {
		this.ws = ws;
		this.received = [];
		this.state = null;
		ws.on("message", (data) => {
			const message = JSON.parse(data.toString());
			this.received.push(message);
			if (message.type === "snapshot") this.state = message.state;
			else if (
				message.type === "snapshot_delta" &&
				this.state &&
				this.state.rev === message.baseRev &&
				message.conversationId === this.state.conversationId
			) this.state = { ...message.state, messages: [...this.state.messages, ...message.appended] };
		});
	}
	send(message) { this.ws.send(JSON.stringify(message)); }
	async waitForType(type, predicate = () => true, timeout = 25000) {
		const started = Date.now();
		while (Date.now() - started < timeout) {
			const index = this.received.findIndex((message) => message.type === type && predicate(message));
			if (index >= 0) return this.received.splice(index, 1)[0];
			await sleep(50);
		}
		throw new Error(`timeout waiting for ${type}`);
	}
	async waitForState(predicate, timeout = 30000) {
		const started = Date.now();
		while (Date.now() - started < timeout) {
			if (this.state && predicate(this.state)) return this.state;
			await sleep(50);
		}
		throw new Error("Timed out waiting for " + predicate + " with " + this.state?.sessionFile + " " +
			JSON.stringify([this.state?.errorMessage, this.state?.runtime?.needsModel, this.received.filter(m => m.type === "notice").slice(-2)]));
	}
	/** Create a terminal in the ACTIVE workspace and wait until it is live. */
	async createTerminal(terminalId, cwd) {
		this.send({ type: "terminal_create", terminalId, cwd, cols: 60, rows: 16 });
		return this.waitForType("terminal_list", (message) => message.terminals.some((item) => item.id === terminalId && item.running));
	}
	/** Require the child process output, even when it spans multiple frames. */
	async expectAlive(terminalId, marker) {
		this.send({ type: "terminal_input", terminalId, data: probeCommand(marker) + "\r" });
		const deadline = Date.now() + 15000;
		let output = "";
		while (!output.includes(probeOutput(marker))) {
			const event = await this.waitForType("terminal_output", message => message.terminalId === terminalId, deadline - Date.now());
			output += event.data;
		}
		check("PTY executed " + marker + " in its original directory", output.includes(probeOutput(marker)));
	}
	/** Switch to another project and back, so the server re-pushes the list. */
	async roundTripProject(dir) {
		this.send({ type: "set_cwd", path: base, source: "ui" });
		await this.waitForState((state) => realpathSync(state.cwd) === realpathSync(base));
		this.send({ type: "set_cwd", path: dir, source: "ui" });
		await this.waitForState((state) => realpathSync(state.cwd) === realpathSync(dir));
	}
}

let client;
let passed = 0;
const check = (name, condition) => {
	assert.ok(condition, name);
	passed++;
	console.log(`  ✓ ${name}`);
};

try {
	const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
	await new Promise((resolve, reject) => {
		ws.once("open", resolve);
		ws.once("error", reject);
	});
	client = new Client(ws);
	client.send({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: "delete-session-terminal-test" });
	await client.waitForType("ready");
	await client.waitForState((state) => Boolean(state.conversationId && state.runtime?.ready));

	// -- 1. deleting the session that created a live terminal ------------------
	client.send({ type: "switch_session", path: sessionA });
	await client.waitForState((state) => state.sessionFile === sessionA);
	const terminalA = "term-live-a";
	await client.createTerminal(terminalA, workdir);
	await client.expectAlive(terminalA, "ALIVE_A");

	client.send({ type: "new_chat" });
	await client.waitForState((state) => state.sessionFile !== sessionA);
	client.received.length = 0;
	client.send({ type: "delete_session", path: sessionA });
	await client.waitForType("sessions", msg => !msg.sessions.some(s => s.path === sessionA));
	const blockA = client.received.find((message) =>
		message.type === "notice" && message.level === "warning" && /终端|正在使用中|后台任务/.test(message.text));
	check("a live terminal no longer blocks deleting its session", !blockA);
	check("session A transcript deleted from disk", !existsSync(sessionA));

	// The PTY must have survived the delete: still listed after re-entering the
	// project, still running, and still echoing input.
	await client.roundTripProject(workdir);
	const listAfterA = await client.waitForType("terminal_list", (message) =>
		message.terminals.some((item) => item.id === terminalA));
	check("the terminal is still listed after the delete", listAfterA.terminals.some((item) => item.id === terminalA && item.running));
	await client.expectAlive(terminalA, "STILL_A");

	// -- 2. deleting the ACTIVE session that owns a live terminal --------------
	client.send({ type: "switch_session", path: sessionB });
	await client.waitForState((state) => state.sessionFile === sessionB);
	const terminalB = "term-live-b";
	await client.createTerminal(terminalB, workdir);
	await client.expectAlive(terminalB, "ALIVE_B");
	const activeB = client.state.conversationId;
	client.received.length = 0;
	client.send({ type: "delete_session", path: sessionB });
	await client.waitForState((state) => state.conversationId !== activeB);
	await client.waitForType("sessions", msg => !msg.sessions.some(s => s.path === sessionB));
	const blockB = client.received.find((message) =>
		message.type === "notice" && /正在使用中|无法离开|仍在运行|仍有后台任务|运行中的终端/.test(message.text));
	check("the active session closes without a terminal warning", !blockB);
	check("session B transcript deleted from disk", !existsSync(sessionB));
	await client.roundTripProject(workdir);
	const listAfterB = await client.waitForType("terminal_list", (message) =>
		message.terminals.some((item) => item.id === terminalB));
	check("its terminal survived too", listAfterB.terminals.some((item) => item.id === terminalB && item.running));
	await client.expectAlive(terminalB, "STILL_B");

	// -- 3. last conversation of a project ------------------------------------
	// File paths are scoped to the current workspace. Cross-project switches use the owned conversation ID.
	client.send({ type: "switch_conversation", id: chats[2].id });
	await client.waitForState((state) => state.sessionFile === sessionD);
	check("project switched to the solo workspace", realpathSync(client.state.cwd) === realpathSync(soloDir));
	const terminalD = "term-solo";
	await client.createTerminal(terminalD, soloDir);
	await client.expectAlive(terminalD, "ALIVE_D");
	const activeD = client.state.conversationId;
	client.received.length = 0;
	client.send({ type: "delete_session", path: sessionD });
	await client.waitForState((state) => state.conversationId !== activeD);
	await client.waitForType("sessions", msg => !msg.sessions.some(s => s.path === sessionD));
	const blockD = client.received.find((message) =>
		message.type === "notice" && /正在使用中|无法离开|仍在运行|仍有后台任务|运行中的终端/.test(message.text));
	check("the sole conversation of a project closes", !blockD);
	check("an empty fresh chat takes over", client.state.sessionFile !== sessionD && client.state.messages.length === 0);
	check("session D transcript deleted from disk", !existsSync(sessionD));

	// Re-entering the project must still surface that terminal (nothing is left
	// anchored to the deleted conversation).
	await client.roundTripProject(soloDir);
	await client.waitForState((state) => realpathSync(state.cwd) === realpathSync(soloDir));
	const soloList = await client.waitForType("terminal_list", (message) =>
		message.terminals.some((item) => item.id === terminalD));
	check("its terminal is reachable again on re-entry", soloList.terminals.some((item) => item.id === terminalD && item.running));
	await client.expectAlive(terminalD, "STILL_D");

	// -- 4. an exited terminal keeps its scrollback ---------------------------
	const terminalExit = "term-exited";
	await client.createTerminal(terminalExit, soloDir);
	client.send({ type: "terminal_input", terminalId: terminalExit, data: "exit\r" });
	await client.waitForType("terminal_exit", (message) => message.terminalId === terminalExit);
	const exitedList = await client.waitForType("terminal_list", (message) =>
		message.terminals.some((item) => item.id === terminalExit && !item.running));
	check("an exited terminal stays in the list with running=false", !exitedList.terminals.find((item) => item.id === terminalExit).running);
	check("its live siblings are untouched", exitedList.terminals.some((item) => item.id === terminalD && item.running));

	console.log(`\n${passed} checks passed`);
} catch (error) {
	console.error(`✗ ${error.message}`);
	process.exitCode = 1;
} finally {
	client?.ws.close();
	await server.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
