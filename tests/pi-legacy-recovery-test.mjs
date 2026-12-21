import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fixture } from "./lib/pi-session-fixture.mjs";
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { ConversationIndex } = await import("../dist/server/pi/catalog.js");
const { recoverLegacy } = await import("../dist/server/pi/legacy-recovery.js");
const { acquireSessionOwnership } = await import("../dist/server/pi/ownership.js");
const { officialDirectory } = await import("../dist/server/pi/session-file.js");

async function setup(t) {
	const { cwd, work } = await fixture(t);
	const root = join(work, "pi"), owner = randomUUID();
	const index = new ConversationIndex(root);
	t.after(() => index.close());
	index.recoverLegacy();
	assert.deepEqual(index.db.prepare("SELECT name FROM sqlite_master WHERE name IN ('jobs', 'plan_handoff_intents')").all(), []);
	return { cwd, root, owner, index, db: index.db };
}

test("v94 folded sessions become independent without changing either file or selection", async t => {
	const { cwd, owner, index } = await setup(t);
	const old = randomUUID(), next = randomUUID();
	const item = { cwd, owner, count: 1, created: 1, updated: 2 };
	index.save({ ...item, id: old, foldedUnder: next });
	index.save({ ...item, id: next, planParent: old }, true);
	index.recoverLegacy();
	assert.deepEqual(index.list(owner).sort((a, b) => a.id.localeCompare(b.id)),
		[old, next].sort((a, b) => a.localeCompare(b)).map(id => ({ ...item, id })));
	index.remove({ ...item, id: old });
	assert.equal(index.selected(owner, cwd), next);
	assert.equal(index.list(owner).length, 1);
});

for (const phase of ["creating", "header", "mismatch", "written"]) {
	test("v94 interrupted handoff preserves JSONL and never replays after " + phase, async t => {
		const { cwd, root, owner, index, db } = await setup(t);
		const dir = officialDirectory(cwd);
		mkdirSync(dir, { recursive: true });
		const source = SessionManager.create(cwd, dir);
		const old = source.getSessionId();
		index.save({ id: old, file: source.getSessionFile(), owner, cwd, count: 1, created: 1, updated: 2 }, true);
		const child = SessionManager.create(cwd, dir);
		child.newSession({ parentSession: source.getSessionFile() });
		const id = child.getSessionId(), file = child.getSessionFile();
		const prompt = "approved";
		const hash = createHash("sha256").update(prompt).digest("hex");
		const entries = [child.getHeader()];
		if (phase === "written" || phase === "mismatch") {
			child.appendMessage({ role: "user", timestamp: Date.now(), content: phase === "written" ? prompt : "different" });
			entries.push(...child.getEntries());
		}
		const json = entries.map(e => JSON.stringify(e)).join("\n") + "\n";
		if (phase !== "creating") writeFileSync(file, json);
		db.exec("CREATE TABLE plan_handoff_intents(key TEXT PRIMARY KEY, owner, old_id, new_id, file, prompt_hash, phase)");
		db.prepare("INSERT INTO plan_handoff_intents VALUES (?,?,?,?,?,?,?)").run(randomUUID(), owner, old,
			phase === "creating" ? null : id, phase === "creating" ? null : file, hash, phase === "creating" ? "creating" : "candidate");
		const lock = acquireSessionOwnership(root, old);
		try {
			index.recoverLegacy();
			assert.notEqual(db.prepare("SELECT phase FROM plan_handoff_intents").get().phase, "interrupted");
		} finally { lock.release(); }
		index.recoverLegacy();
		index.recoverLegacy();
		assert.equal(db.prepare("SELECT phase FROM plan_handoff_intents").get().phase, "interrupted");
		assert.equal(index.list(owner).length, phase === "written" ? 2 : 1);
		assert(index.list(owner).every(row => row.interrupted));
		assert.equal(index.selected(owner, cwd), old);
		if (phase !== "creating") assert.equal(readFileSync(file, "utf8"), json);
	});
}

test("v94 jobs require the same boot, leader and start time before cleanup", async t => {
	const { db, root, index } = await setup(t);
	db.exec("CREATE TABLE jobs(jobId TEXT PRIMARY KEY, hostPid, pid, pgid, bootId, startTime, status)");
	for (const pid of [10, 11, 12, 13, 14]) {
		db.prepare("INSERT INTO jobs VALUES (?,?,?,?,?,?,'running')").run(randomUUID(), pid === 14 ? process.pid : 99999999,
			pid, pid === 12 ? 11 : pid, pid === 11 ? "previous" : "boot", "first");
	}
	const killed = [];
	const processes = {
		boot: () => "boot",
		inspect: pid => ({ pid, pgid: pid, startTime: pid === 13 ? "reused" : "first" }),
		terminate: pid => killed.push(pid),
	};
	recoverLegacy(index, root, processes);
	recoverLegacy(index, root, processes);
	assert.deepEqual(killed, [10]);
	assert.deepEqual(db.prepare("SELECT pid FROM jobs WHERE status='running'").all().map(row => row.pid), [14]);
});
