import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HandoffStore } from "../../server/handoff-store.js";

let root: string, store: HandoffStore;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "handoff-store-"));
	store = new HandoffStore(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function segment(source: string, markdown = "summary") {
	const tx = randomUUID(), directory = join(store.directory, tx);
	mkdirSync(directory, { recursive: true });
	const target = join(directory, "session.jsonl");
	writeFileSync(target, "staged");
	writeFileSync(join(directory, "handoff.md"), markdown);
	writeFileSync(join(directory, "archive.md"), markdown);
	return { source, target, tx, leaf: "fixture-leaf" };
}

it("defaults to 50%, preserves explicit settings and validates input before writing", () => {
	expect(store.settings).toEqual({ enabled: true, thresholdPercent: 50 });
	store.configure(false, 40);
	for (const invalid of [39, 71, NaN, 49.5]) expect(() => store.configure(true, invalid)).toThrow();
	expect(new HandoffStore(root).settings).toEqual({ enabled: false, thresholdPercent: 40 });
});

it("recovers the committed prefix, checks artifact integrity and cleans only the removed chain", () => {
	const first = segment(join(root, "first.jsonl"), "first summary");
	store.commit(first, "first summary");
	const second = segment(first.target, "second summary");
	store.commit(second, "second summary");
	const other = segment(join(root, "unrelated.jsonl"), "other summary");
	store.commit(other, "other summary");
	const orphan = segment(second.target);
	store = new HandoffStore(root);
	expect(existsSync(orphan.target)).toBe(false);
	expect(store.active(first.source)).toBe(second.target);
	expect(store.ancestors(first.target)).toHaveLength(1);
	expect(store.ancestors(second.target).map(link => store.markdown(link))).toEqual(["first summary", "second summary"]);
	expect(() => store.commit(first, "duplicate")).toThrow();
	const consumed = store.ancestors(second.target)[1];
	rmSync(join(store.directory, second.tx, "handoff.md"));
	expect(store.markdown(consumed)).toBe("second summary");
	writeFileSync(join(store.directory, second.tx, "archive.md"), "different");
	expect(() => store.markdown(consumed)).toThrow(/checksum/);
	store.removeChain(first.source);
	expect(existsSync(first.target)).toBe(false);
	expect(existsSync(second.target)).toBe(false);
	expect(existsSync(other.target)).toBe(true);
});

it("retains receipt ownership, FIFO order and an uncertain delivery across restart", () => {
	const source = join(root, "original.jsonl");
	for (const [client, requestId] of [["a", "first"], ["b", "first"], ["a", "second"]]) {
		store.enqueue({ source, client, requestId, text: requestId, queue: true, attachments: [{ path: "work.txt" }] });
	}
	store.claim(store.pending("a", source)[0]);
	const next = segment(source);
	store.commit(next, "summary");
	store = new HandoffStore(root);
	const pending = store.pending("a", next.target);
	expect(pending.map(item => [item.requestId, item.status])).toEqual([["first", "delivering"], ["second", "queued"]]);
	expect(pending[0].attachments).toEqual([{ path: "work.txt" }]);
	store.finish(pending[0]);
	expect(store.pending("b", next.target)).toHaveLength(1);
	expect(store.pending("a", next.target)).toHaveLength(1);
});
