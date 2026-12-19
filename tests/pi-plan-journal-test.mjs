import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fixture } from "./lib/pi-session-fixture.mjs";
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { ConversationIndex } = await import("../dist/server/pi/catalog.js");
const { PlanJournal } = await import("../dist/server/pi/plan-journal.js");
const { acquireSessionOwnership } = await import("../dist/server/pi/ownership.js");
const { officialDirectory } = await import("../dist/server/pi/session-file.js");
const { executionPrompt } = await import("../dist/server/pi/extensions/plan-state.js");

async function setup(t) {
	const { cwd, work } = await fixture(t);
	const dir = officialDirectory(cwd);
	mkdirSync(dir, { recursive: true });
	const root = join(work, "pi");
	let index, journal;
	const reopen = () => {
		index?.close();
		index = new ConversationIndex(root);
		journal = new PlanJournal(index, root);
		return { index, journal };
	};
	reopen();
	t.after(() => index.close());
	const source = SessionManager.create(cwd, dir);
	source.appendMessage({ role: "user", timestamp: Date.now(), content: "original" });
	const id = source.getSessionId(), owner = randomUUID();
	const old = { id, cwd, owner, file: source.getSessionFile(), title: "Original", count: 1, created: 123, updated: 456 };
	index.save(old, true);
	const draft = { id: randomUUID(), title: "Plan", revision: 5, text: "Execute only this", comments: [] };
	const action = { kind: "review", action: "execute", reviewId: draft.id, revision: 5 };
	const execution = { provider: "fixture", modelId: "fixture-chat", thinkingLevel: "off" };
	const begin = () => journal.begin(old, randomUUID(), draft, action, execution, executionPrompt(draft));
	const key = begin();
	assert.throws(begin, /already/);
	const fresh = SessionManager.create(cwd, dir);
	fresh.newSession({ parentSession: old.file });
	const file = fresh.getSessionFile(), child = fresh.getSessionId();
	const reserve = () => journal.candidate(old, key, child, file);
	const write = () => fresh.appendMessage({ role: "user", timestamp: Date.now(), content: executionPrompt(draft) });
	return { root, old, owner, begin, key, child, file, fresh, write, reserve, index, journal, reopen };
}

for (const point of ["creating", "candidate", "header", "bound", "first-user", "mid-transaction", "committed"]) {
	test("recover plan intent after " + point, async t => {
		const { root, old, owner, begin, key, child, file, fresh, write, reserve, index, journal, reopen } = await setup(t);
		const switched = ["first-user", "mid-transaction", "committed"].includes(point);
		if (point !== "creating") {
			reserve();
			assert.throws(reserve);
			if (point === "header") writeFileSync(file, JSON.stringify(fresh.getHeader()) + "\n");
			if (point === "bound") {
				const writer = acquireSessionOwnership(root, child);
				try {
					writer.bind(process.pid);
					journal.recover();
					assert.equal(index.db.prepare("SELECT phase FROM plan_handoff_intents").get().phase, "candidate");
				} finally { writer.release(); }
			}
			if (!switched) assert.throws(() => journal.commit(old, key));
		}
		if (switched) write();
		if (point === "mid-transaction") {
			index.db.exec("CREATE TEMP TRIGGER stop BEFORE UPDATE OF phase ON plan_handoff_intents BEGIN SELECT RAISE(ABORT,'crash'); END;");
			assert.throws(() => journal.commit(old, key), /crash/);
			assert.deepEqual(index.list(owner), [old]);
			assert.equal(index.selected(owner, old.cwd), old.id);
		}
		if (point === "committed") journal.commit(old, key);
		const next = reopen();
		next.journal.recover();
		next.journal.recover(owner);
		assert.throws(begin, /already/);
		const rows = next.index.list(owner);
		assert.equal(rows.length, switched ? 2 : 1);
		assert.equal(next.index.selected(owner, old.cwd), switched ? child : old.id);
		assert.equal(rows.find(i => i.id === old.id).foldedUnder, switched ? child : undefined);
		assert.equal(rows.find(i => i.id === child)?.planParent, switched ? old.id : undefined);
		assert.equal(existsSync(file), switched);
		assert.equal(next.index.db.prepare("SELECT phase FROM plan_handoff_intents").get().phase, switched ? "committed" : "interrupted");
	});
}

test("neither a changed first message nor a forged candidate path is adopted or removed", async t => {
	const { index, journal, old, owner, key, child, reserve, file, fresh } = await setup(t);
	assert.throws(() => journal.candidate(old, key, child, join(old.cwd, child + ".jsonl")));
	reserve();
	fresh.appendMessage({ role: "user", timestamp: Date.now(), content: "unrelated" });
	const before = readFileSync(file);
	assert.throws(() => journal.commit(old, key), /different/);
	journal.recover();
	assert.deepEqual(readFileSync(file), before);
	assert.equal(index.selected(owner, old.cwd), old.id);
});
