import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, normalize } from "node:path";
import type { OmpAgent } from "../protocol.js";
import { isRecord } from "./framing.js";
import { childTranscript, INSPECTION_PAGE_BYTES, CHILD_PAGE_LENGTH } from "./inspection.js";

/** The v2 RPC child registry is process-local. A completed 19.5.1 task
 * persists its own native session next to the parent. Inspect only the
 * direct child named by a task result on the selected branch. No session
 * activation, registry mutation or command dispatch takes place here. */
export async function savedChildTranscript(sessionDir: string, parentFile: string, agent: OmpAgent, before?: number) {
	if (!agent.parentToolCallId || !/^[A-Za-z0-9_-]{1,48}$/.test(agent.id)) return;
	if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) return;
	try {
		const root = await realpath(sessionDir);
		const parent = await realpath(parentFile);
		if (dirname(parent) !== root || !parent.endsWith(".jsonl") || !(await lstat(parentFile)).isFile()) return;
		const directory = join(root, basename(parent, ".jsonl"));
		if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) return;
		const path = join(directory, agent.id + ".jsonl");
		const entry = await lstat(path);
		if (!entry.isFile() || await realpath(path) !== path) return;
		const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino) return;
			let header = false, initialized = false, count = 0, bytes = 0;
			const page: { message: unknown; size: number }[] = [];
			for await (const line of file.readLines({ autoClose: false })) {
				if (!line.trim()) continue;
				const row: unknown = JSON.parse(line);
				if (!isRecord(row)) return;
				if (!header && row.type === "title") continue;
				if (!header) {
					if (row.type !== "session" || row.forkTrigger !== "task" || typeof row.parentSession !== "string") return;
					const owner = normalize(row.parentSession);
					if (owner !== parent && owner !== normalize(parentFile)) return;
					header = true;
					continue;
				}
				if (row.type === "session") return;
				if (row.type === "session_init") {
					if (row.parentToolCallId !== agent.parentToolCallId) return;
					initialized = true;
				}
				// Match readRpcSubagentTranscript's indexing. Retain only one
				// window, including at least one complete large message.
				if (row.type !== "message") continue;
				if (!initialized) return;
				if (count === before) break;
				count++;
				const size = Buffer.byteLength(line);
				page.push({ message: row.message, size });
				bytes += size;
				while (page.length > 1 && (page.length > CHILD_PAGE_LENGTH || bytes > INSPECTION_PAGE_BYTES)) bytes -= page.shift()!.size;
			}
			if (!initialized || before !== undefined && count < before) return;
			return childTranscript(page.map(row => row.message), page.length, count - page.length);
		} finally {
			await file.close();
		}
	} catch {
		// Missing, rotated or incomplete artifacts all have the same UI.
		// Never forward a storage path or a raw JSON parse error.
		return;
	}
}
