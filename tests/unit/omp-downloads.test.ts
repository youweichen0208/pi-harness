import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { OmpChat } from "../../server/omp/chat.js";
import { OmpDownloads, nativeToolText } from "../../server/omp/downloads.js";

it("retires unused and still-preparing exports on navigation, preserving an active transfer", async () => {
	const root = await mkdtemp(join(tmpdir(), "omp-downloads-"));
	const file = join(root, "session.jsonl"), dir = join(root, "exports");
	const downloads = new OmpDownloads(dir);
	const chat = {
		busy: false, identity: { id: "a", file },
		command: async () => ({ data: { entries: [], leafId: null } }),
	} as unknown as OmpChat;
	try {
		await writeFile(file, JSON.stringify({ type: "session", id: "a", version: 3 }) + "\n");
		const transfer = await downloads.prepare(chat, "jsonl", () => true);
		const inUse = downloads.consume("a", "a", transfer.token)!;
		const pending = await downloads.prepare(chat, "jsonl", () => true);
		// Navigation away and back can leave the same chat object active.
		const stale = expect(downloads.prepare(chat, "jsonl", () => true)).rejects.toThrow(/changed/);
		await downloads.discardPending();
		await stale;
		expect(downloads.consume("a", "a", pending.token)).toBeUndefined();
		expect(existsSync(inUse.path)).toBe(true);
		expect(await readdir(dir)).toEqual([transfer.token + ".jsonl"]);
		await downloads.finish(transfer.token);
		expect(await readdir(dir)).toEqual([]);
	} finally {
		await downloads.close();
		await rm(root, { recursive: true, force: true });
	}
});

it.each([false, true])("preserves the session header and only the active branch (title slot: %s)", async title => {
	const root = await mkdtemp(join(tmpdir(), "omp-export-header-"));
	const file = join(root, "session.jsonl"), downloads = new OmpDownloads(join(root, "exports"));
	const header = { type: "session", id: "a", version: 3, cwd: root };
	const prefix = [...(title ? [{ type: "title", v: 1, title: "Home", updatedAt: new Date().toISOString(), pad: "" }] : []), header];
	const user = { type: "message", id: "u", parentId: null, message: { role: "user", content: "test" } };
	const active = { type: "message", id: "a1", parentId: user.id, message: { role: "assistant", content: "ok" } };
	const entries = [user, { ...active, id: "inactive" }, active];
	const chat = {
		busy: false, identity: { id: "a", file }, command: async () => ({ data: { entries, leafId: active.id } }),
	} as unknown as OmpChat;
	try {
		await writeFile(file, [...prefix, ...entries].map(e => JSON.stringify(e)).join("\n"));
		const result = await downloads.prepare(chat, "jsonl", () => true);
		const path = downloads.consume("a", "a", result.token)!.path;
		expect((await readFile(path, "utf8")).trim().split("\n").map(line => JSON.parse(line))).toEqual([...prefix, user, active]);
		await writeFile(file, JSON.stringify({ ...header, id: "other" }));
		await expect(downloads.prepare(chat, "jsonl", () => true)).rejects.toThrow(/header/);
	} finally {
		await downloads.close();
		await rm(root, { recursive: true, force: true });
	}
});

it("selects a tool result by branch and entry, including a live result without an entry ID", async () => {
	const call = { role: "assistant", content: [{ type: "toolCall", name: "read", id: "same" }] };
	const result = (text: string, timestamp: number) => ({ role: "toolResult", toolName: "read", toolCallId: "same", timestamp, content: [{ type: "text", text }] });
	const entry = (id: string, parentId: string | null, message: object) => ({ type: "message", id, parentId, message });
	const entries = [
		entry("a", null, call), entry("sibling", "a", result("unused branch", 1)), entry("r", "a", result("original", 1)),
		entry("u", "r", { role: "user", content: "again" }), entry("b", "u", call), entry("s", "b", result("updated", 2)),
	];
	const chat = {
		state: { messages: [
			{ ...result("original", 1), id: "before", entryId: "r" }, { ...result("updated", 2), id: "live" },
			{ ...result("unused branch", 1), id: "gone", entryId: "sibling" },
		] },
		command: async () => ({ data: { entries, leafId: "s" } }),
	} as unknown as OmpChat;
	await expect(nativeToolText(chat, "same", "before")).resolves.toBe("original");
	await expect(nativeToolText(chat, "same", "live")).resolves.toBe("updated");
	await expect(nativeToolText(chat, "same", "gone")).rejects.toThrow(/No output/);
	await expect(nativeToolText(chat, "same")).rejects.toThrow(/Ambiguous/);
	await expect(nativeToolText(chat, "other", "before")).rejects.toThrow(/unavailable/);
});
