import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { testEnv, scrubHostEnv } from "./lib/test-env.mjs";
import { scriptedProvider } from "./lib/pi-contract-provider.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { test } from "node:test";
import { WorkerConnection } from "../dist/server/pi/connection.js";

scrubHostEnv();
async function until(predicate) {
	const deadline = Date.now() + 15000;
	while (!(await predicate())) {
		assert(Date.now() < deadline, "expected worker activity did not arrive");
		await pause(15);
	}
}
test("dedicated workers, capacity, ownership, crash recovery and idle eviction", { timeout: 90000 }, async () => {
	const provider = await scriptedProvider();
	const root = mkdtempSync(join(tmpdir(), "pi-worker-")),
		cwd = join(root, "project");
	Object.assign(process.env, profileEnv(root, { models: provider.models }));
	mkdirSync(cwd);
	const { ManagedSession } = await import("../dist/server/pi/managed-session.js");
	const { WorkerPool } = await import("../dist/server/pi/pool.js");
	const workers = [],
		pool = new WorkerPool(2, 10000);
	function config(clientId, id = randomUUID()) {
		const events = [],
			exit = Promise.withResolvers();
		return {
			clientId,
			id,
			entry: "chat",
			cwd,
			dataDir: root,
			onEvent: (e) => events.push(e),
			onExit: (err) => exit.resolve(err),
			events,
			exit,
		};
	}
	async function start(options) {
		const w = await ManagedSession.open(options, pool);
		workers.push(w.session);
		return w;
	}
	const hold = Promise.withResolvers();
	try {
		const a = config("a"),
			b = config("b");
		const [wa, wb] = await Promise.all([start(a), start(b)]);
		assert.notEqual(wa.session.pid, wb.session.pid);
		assert.equal(pool.size, 2);
		provider.reply = () => hold.promise;
		await Promise.all([wa.session, wb.session].map((session) => session.request({ kind: "prompt", text: "wait" })));
		const before = Date.now();
		await assert.rejects(
			start(config("a")),
			(err) => err.code === "worker_capacity" && err.busy.length === 1 && err.busy[0].sessionId === a.id,
		);
		assert(Date.now() - before < 250);
		await assert.rejects(ManagedSession.open(config("a", a.id), new WorkerPool()), /exclusive/);
		await until(() => provider.requests.length >= 2);
		process.kill(wa.session.pid, "SIGKILL");
		assert.match((await a.exit.promise).message, /exited/);
		const recovery = await start({ ...config("a", a.id), file: wa.state.file });
		assert.equal(recovery.state.messages.length, 1);
		assert.equal(recovery.state.messages[0].role, "user");
		assert.equal(provider.requests.length, 2);
		hold.resolve("finished");
		await until(() => b.events.some((e) => e.state?.idle && e.state?.messages?.length > 1));
		assert(b.events.some((e) => e.state?.idle && e.state?.messages?.length > 1));
		await start(config("c"));
		assert(!recovery.session.available);
		assert(wb.session.available);
	} finally {
		hold.resolve("finished");
		await Promise.all(workers.map((w) => w.close()));
		await provider.close();
		rmSync(root, { recursive: true, force: true, maxRetries: 5 });
	}
});
test("prompt acceptance, native follow-up, fork and external CLI write isolation", { timeout: 90000 }, async () => {
	const provider = await scriptedProvider();
	const root = mkdtempSync(join(tmpdir(), "worker-")),
		cwd = join(root, "project"),
		dir = join(root, "sessions");
	const env = testEnv(profileEnv(root, { models: provider.models }));
	mkdirSync(cwd);
	const events = [];
	const identity = {
		sessionId: randomUUID(),
		clientId: "client",
		entryType: "chat",
		workspace: cwd,
		runtimeId: randomUUID(),
		allowedTools: new Set(),
	};
	const boot = {
		id: identity.sessionId,
		entry: "chat",
		cwd,
		dir,
		agentDir: env.PI_CODING_AGENT_DIR,
		runtimeId: identity.runtimeId,
		dataDir: root,
	};
	const response = Promise.withResolvers(),
		hold = Promise.withResolvers();
	const conn = new WorkerConnection({ identity, operations: new Map(), env, event: (e) => events.push(e), exit: () => {} });
	try {
		const state = await conn.request({ kind: "start", boot }, 30000);

		provider.reply = () => response.promise;
		assert.equal(await conn.request({ kind: "prompt", text: "hello" }, 5000), "started");
		await until(() => provider.requests.length > 0);
		assert(readFileSync(state.file, "utf8").includes("hello"));
		await conn.request({ kind: "prompt", text: "queued", mode: "followUp" });
		provider.reply = () => "second";
		// A single synchronous SSE response can be coalesced into a snapshot.
		// Hold the next chunk until the Worker has published the partial.
		response.resolve({ text: "fir", continuation: async () => {
			await until(() => events.some(e => e.state?.streamingMessage?.content.some(block => block.type === "text" && block.text === "fir")));
			return "st";
		} });
		await until(async () => {
			const now = await conn.request({ kind: "state" });
			return now.idle && now.messages.length >= 4;
		});
		const final = await conn.request({ kind: "state" });
		assert(final.idle);
		assert.equal(final.messages.length, 4);
		assert(events.some(e => e.type === "delta" && e.delta.type === "text_delta" && e.delta.delta === "st"));
		assert.equal(final.messages[1].content[0].text, "first");
		assert.equal(final.messages[3].content[0].text, "second");
		const result = await conn.request({ kind: "fork", id: randomUUID(), target: final.messages[2].entryId, position: "before" });
		assert(!readFileSync(result.file, "utf8").includes("queued"));
		provider.reply = () => hold.promise;
		await conn.request({ kind: "prompt", text: "conflict" });
		await until(() => provider.requests.length >= 3);
		appendFileSync(final.file, "\n");
		const original = readFileSync(final.file, "utf8");
		hold.resolve("late answer");
		await until(async () => {
			const state = await conn.request({ kind: "state" });
			return state.conflict && state.idle;
		});
		const conflict = await conn.request({ kind: "state" });
		assert.equal(conflict.conflict, true);
		assert.equal(conflict.idle, true);
		assert.equal(readFileSync(final.file, "utf8"), original);
		await assert.rejects(conn.request({ kind: "prompt", text: "should fail" }), /changed/);
		const saved = await conn.request({ kind: "fork", id: randomUUID() });
		assert(readFileSync(saved.file, "utf8").includes("late answer"));
	} finally {
		response.resolve("");
		hold.resolve("");
		await conn.close();
		await provider.close();
		rmSync(root, { recursive: true, force: true, maxRetries: 5 });
	}
});

test("a first edit and a fast reply remain visible when IPC results and events arrive together", { timeout: 45000 }, async t => {
	const provider = await scriptedProvider();
	const root = mkdtempSync(join(tmpdir(), "pi-order-")), cwd = join(root, "project");
	Object.assign(process.env, profileEnv(root, { models: provider.models }));
	mkdirSync(cwd);
	const { PiWorkbench } = await import("../dist/server/pi/workbench.js");
	const { ClientStateStore } = await import("../dist/server/client-state.js");
	const { observeWorkbench, textOf } = await import("./lib/pi-workbench.mjs");
	const { DatabaseSync } = await import("node:sqlite");
	const owner = randomUUID();
	const app = new PiWorkbench(owner, cwd, new ClientStateStore(join(root, "client-state.json")), () => false);
	const db = new DatabaseSync(join(root, "pi", "workbench.sqlite"), { readOnly: true, timeout: 2000 });
	const wire = observeWorkbench();
	const answer = Promise.withResolvers();
	try {
		app.attach(event => wire.receive(JSON.stringify(event)));
		await app.initialize();
		assert(wire.state.runtime.ready && wire.state.runtime.runtimeId);
		const conversationId = wire.id;
		const indexed = () => JSON.parse(db.prepare("SELECT metadata FROM conversations WHERE owner=? AND id=?").get(owner, conversationId).metadata);

		await t.test("the file is indexed before exposing the first checklist", async t => {
			// Stop the follow-up read until the Worker has published the edit.
			const request = WorkerConnection.prototype.request;
			let indexedFile;
			t.mock.method(WorkerConnection.prototype, "request", async function (action, ...args) {
				if (action.kind === "state" || action.kind === "refresh") {
					await until(() => wire.activity.todos.length === 1);
					indexedFile = indexed().file;
				}
				return request.call(this, action, ...args);
			});
			await app.handle({ type: "pi_set_todos", conversationId, phases: [
				{ name: "Build", tasks: [{ content: "Check files", status: "pending" }] },
			] });
			assert(wire.state.sessionFile && readFileSync(wire.state.sessionFile, "utf8").includes("Check files"));
			assert.equal(indexedFile, wire.state.sessionFile);
		});

		await t.test("a late refresh continuation cannot replace a settled turn", async t => {
			// Node can dispatch the rest of an IPC batch before resuming the
			// Promise for an earlier result. Keep the real Worker and provider.
			const request = WorkerConnection.prototype.request;
			provider.reply = () => answer.promise;
			let settledBeforeReceipt = false;
			t.mock.method(WorkerConnection.prototype, "request", async function (action, ...args) {
				const reply = await request.call(this, action, ...args);
				if (action.kind === "state" || action.kind === "refresh") {
					answer.resolve("done");
					await until(() => wire.activity.events.some(e => e.name === "agent_settled") &&
						!wire.state.isStreaming && textOf(wire.messages.at(-1)) === "done");
					settledBeforeReceipt = true;
				}
				return reply;
			});
			await app.prompt({ type: "prompt", requestId: randomUUID(), text: "Run once." });
			assert(settledBeforeReceipt);
			assert.equal(wire.state.isStreaming, false);
			assert.equal(textOf(wire.messages.at(-1)), "done");
			assert.equal(indexed().activeRun, false);
			assert.equal(provider.requests.length, 1);
		});
	} finally {
		answer.resolve("done");
		db.close();
		await app.close();
		await provider.close();
		rmSync(root, { recursive: true, force: true, maxRetries: 5 });
	}
});
