import { strict as assert } from "node:assert";
import { test } from "node:test";
import { setTimeout as timer } from "node:timers/promises";
import { WorkerPool, WorkerCapacityError } from "../dist/server/pi/pool.js";
import { HostGate } from "../dist/server/pi/identity.js";

const who = (sessionId, clientId = "self") => ({ clientId, sessionId, entryType: "chat" });
const noop = async () => {};
test("startup, drain and foreground sessions occupy slots and errors are scoped", async () => {
	const pool = new WorkerPool(2, 30_000);
	const gate = Promise.withResolvers();
	const lease = await pool.acquire(who("main"), async () => {
		lease.release();
		await gate.promise;
	});
	const peer = await pool.acquire(who("other", "peer"), noop);
	await assert.rejects(
		pool.acquire(who("next"), noop),
		(e) => e instanceof WorkerCapacityError && e.limit === 2 && e.busy.length === 1 && e.busy[0].sessionId === "main",
	);
	lease.setBusy(false);
	const third = pool.acquire(who("replacement"), noop);
	assert.equal(lease.closing, true);
	assert.equal(pool.size, 2);
	await assert.rejects(pool.acquire(who("extra"), noop), WorkerCapacityError);
	gate.resolve();
	(await third).release();
	peer.release();
	assert.equal(pool.size, 0);
});
test("recycle LRU, protect newly busy users and reclaim on independent idle deadlines", async () => {
	const pool = new WorkerPool(2, 50),
		removed = [];
	const a = await pool.acquire(who("a"), async () => {
		removed.push("a");
	});
	const b = await pool.acquire(who("b"), async () => {
		removed.push("b");
	});
	a.setBusy(false);
	b.setBusy(false);
	a.setBusy(false);
	const c = await pool.acquire(who("c"), noop);
	assert.deepEqual(removed, ["b"]);
	a.setBusy(true);
	await timer(80);
	assert.deepEqual(removed, ["b"]);
	a.setBusy(false);
	await timer(80);
	assert.deepEqual(removed, ["b", "a"]);
	assert.equal(pool.size, 1);
	c.release();
});
test("host identities are channel-bound with single-use request IDs and revocation", async () => {
	const actions = [];
	const pending = Promise.withResolvers();
	const scopes = new Set(["read"]);
	const gate = new HostGate(
		{ ...who("own"), runtimeId: "now", workspace: "fixture", allowedTools: scopes },
		new Map([
			[
				"read",
				async (args, identity) => {
					actions.push([args, identity.sessionId]);
					if (args === "wait") await pending.promise;
					return identity.clientId;
				},
			],
			[
				"write",
				() => {
					throw Error("unexpected execution");
				},
			],
		]),
	);
	const frame = { type: "host", id: 1, name: "read", args: "safe" };
	for (const key of ["sessionId", "clientId", "runtimeId", "entryType", "workspace", "allowedTools"]) {
		await assert.rejects(gate.dispatch({ ...frame, [key]: "forged" }), /Invalid or expired/);
	}
	scopes.add("write");
	await assert.rejects(gate.dispatch({ ...frame, name: "write" }), /Invalid or expired/);
	assert.equal(await gate.dispatch(frame), "self");
	await assert.rejects(gate.dispatch(frame), /Invalid or expired/);
	const result = gate.dispatch({ ...frame, id: 2, args: "wait" });
	gate.revoke();
	pending.resolve();
	await assert.rejects(result, /expired/);
	await assert.rejects(gate.dispatch({ ...frame, id: 3 }), /expired/);
	assert.deepEqual(actions, [
		["safe", "own"],
		["wait", "own"],
	]);
});

import { after } from "node:test";

import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	mkdtempSync,
	mkdirSync,
	existsSync,
	rmSync,
	readFileSync,
	writeFileSync,
	appendFileSync,
	statSync,
	utimesSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { scrubHostEnv } from "./lib/test-env.mjs";
scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-file-check-")),
	agentDir = join(root, "agent");
Object.assign(process.env, { HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: agentDir });
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { fingerprint, guardedSession, officialDirectory, readSession, sameFingerprint, watchSession } = await import(
	"../dist/server/pi/session-file.js"
);
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
const msg = (content) => ({ role: "user", timestamp: Date.now(), content });

test("read-only browsing cannot repair an older or partially-written file", () => {
	const dir = officialDirectory(root);
	assert.equal(existsSync(dir), false);
	const source = SessionManager.create(root);
	source.appendMessage(msg("first"));
	const file = source.getSessionFile();
	const older = readFileSync(file, "utf8").replace('"version":3', '"version":2').trimEnd() + '\n{"incomplete":';
	writeFileSync(file, older);
	const stamp = fingerprint(file);
	const manager = readSession(file, root, source.getSessionId());
	assert.equal(manager.isPersisted(), false);
	assert.equal(manager.getBranch()[0].message.content, "first");
	manager.appendCustomEntry("revision", 1);
	assert.deepEqual(fingerprint(file), stamp);
	assert.equal(readFileSync(file, "utf8"), older);
	assert.throws(() => readSession(file, root, "somebody-else"), /identity/);
	assert.throws(() => readSession(file, agentDir), /outside/);
});

test("external CLI append separates the in-flight branch, including a pending reply", () => {
	const source = SessionManager.create(root);
	let conflicts = 0;
	const guard = guardedSession(source, () => conflicts++);
	guard.manager.appendMessage(msg("initial"));
	assert(!guard.changed());
	const path = source.getSessionFile();
	const other = SessionManager.open(path);
	other.appendCustomEntry("CLI", "outside");
	assert(guard.changed());
	const before = fingerprint(path);
	guard.manager.appendMessage(msg("second"));
	guard.manager.appendCustomEntry("local", "next");
	assert(guard.detached);
	assert.equal(conflicts, 1);
	assert.equal(guard.manager.getSessionFile(), path);
	assert.deepEqual(fingerprint(path), before);
	assert.deepEqual(
		guard.manager.getBranch().map((e) => e.message?.content ?? e.data),
		["initial", "second", "next"],
	);
	assert.equal(readSession(path, root).getLeafEntry().data, "outside");
});

test("the fingerprint distinguishes preserved timestamps, size and 4 KiB boundary", () => {
	const path = join(root, "same-size");
	writeFileSync(path, "a".repeat(8192));
	const date = new Date(1700000000000);
	utimesSync(path, date, date);
	const original = fingerprint(path);
	writeFileSync(path, "a".repeat(8191) + "b");
	utimesSync(path, date, date);
	const changed = fingerprint(path);
	assert.equal(changed.mtimeNs, original.mtimeNs);
	assert.equal(changed.size, original.size);
	assert.equal(changed.ino, original.ino);
	assert(!sameFingerprint(changed, original));
	writeFileSync(path, "b" + "a".repeat(8190) + "b");
	utimesSync(path, date, date);
	assert(sameFingerprint(changed, fingerprint(path)));
	assert(!sameFingerprint(changed, { ...changed, ino: changed.ino + "1" }));
});

test("polling detects a newly created session directory even when watching was unavailable", async () => {
	const file = join(root, "later", "new.jsonl");
	let events = 0;
	const close = watchSession(
		file,
		() => {
			if (existsSync(file)) events++;
		},
		15,
	);
	mkdirSync(join(root, "later"));
	writeFileSync(file, "new");
	try {
		for (let i = 0; i < 100 && !events; i++) await delay(10);
		assert(events > 0);
	} finally {
		close();
	}
	const total = events;
	await delay(120);
	assert.equal(events, total);
});

test("per-client project selections are durable and an unowned CLI history stays private after selection", async () => {
	const { ConversationIndex } = await import("../dist/server/pi/catalog.js");
	const dbRoot = join(root, "workbench");
	const cwd = join(root, "project"),
		other = join(root, "another");
	mkdirSync(cwd);
	mkdirSync(other);
	const native = SessionManager.create(cwd);
	native.appendMessage(msg("local CLI turn"));
	const file = native.getSessionFile(),
		original = fingerprint(file);
	let index = new ConversationIndex(dbRoot);
	try {
		const [found] = index.discover("first", cwd);
		assert.equal(found.id, native.getSessionId());
		assert.equal(found.title, "local CLI turn");
		assert.equal(index.selected("first", cwd), undefined);
		assert.deepEqual(index.list("first"), []);
		const [also] = index.discover("second", cwd);
		index.claim(found);
		index.save(found, true);
		assert.throws(() => index.claim(also), /different client/);
		assert.deepEqual(index.discover("second", cwd), []);
		assert.deepEqual(index.discover("first", other), []);
		index.save({ ...found, id: "another", cwd: other, file: undefined }, true);
		index.close();
		index = new ConversationIndex(dbRoot);
		assert.equal(index.selected("first", cwd), found.id);
		assert.equal(index.selected("first", other), "another");
		assert.equal(index.selected("second", cwd), undefined);
		assert.throws(
			() =>
				index.transaction(() => {
					index.save({ ...found, id: "uncommitted" }, true);
					throw Error("crash");
				}),
			/crash/,
		);
		assert.equal(index.selected("first", cwd), found.id);
		assert.equal(index.list("first").length, 2);
		index.remove(found);
		assert.equal(index.selected("first", cwd), undefined);
		assert.deepEqual(fingerprint(file), original);
	} finally {
		index.close();
	}
});

test("CLI storage precedence includes cwd settings, the environment and home-relative overrides", () => {
	const cwd = join(root, "workspace");
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	const project = join(cwd, ".pi", "settings.json");
	const global = join(agentDir, "settings.json");
	mkdirSync(agentDir, { recursive: true });
	try {
		writeFileSync(global, JSON.stringify({ sessionDir: "shared" }));
		assert.equal(officialDirectory(cwd), join(cwd, "shared"));
		writeFileSync(project, JSON.stringify({ sessionDir: "project-specific" }));
		assert.equal(officialDirectory(cwd), join(cwd, "project-specific"));
		process.env.PI_CODING_AGENT_SESSION_DIR = "~/my-conversations";
		assert.equal(officialDirectory(cwd), join(root, "my-conversations"));
		assert.equal(existsSync(join(root, "my-conversations")), false);
	} finally {
		delete process.env.PI_CODING_AGENT_SESSION_DIR;
		rmSync(global, { force: true });
	}
});
