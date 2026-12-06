import { homedir } from "node:os";
import { resolve } from "node:path";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { UiSummaryFiles, UiSummaryReadRef } from "./protocol.js";

type SessionSource = Pick<SessionManager, "getEntry" | "getCwd">;
const SCAN_CAP = 10_000;

function normalizedPath(path: string, cwd: string): string {
	const slashed = path.replaceAll("\\", "/");
	const expanded = slashed.startsWith("~/") ? `${homedir().replaceAll("\\", "/")}/${slashed.slice(2)}` : slashed;
	return resolve(cwd, expanded).replaceAll("\\", "/");
}

/** Attach native result-entry references without putting historical tool output
 * into every snapshot. The browser resolves these references via tree_content. */
export function withSummaryReadRefs(files: UiSummaryFiles, summary: SessionEntry, session: SessionSource): UiSummaryFiles {
	if (files.read.length === 0 || (summary.type !== "compaction" && summary.type !== "branch_summary")) return files;
	const cwd = session.getCwd();
	const wanted = new Map(files.read.map(path => [normalizedPath(path, cwd), path]));
	const refs: Record<string, UiSummaryReadRef> = {};
	const results = new Map<string, { entryId: string; isError?: boolean }>();
	const startAt = summary.type === "branch_summary" ? summary.fromId : summary.parentId;
	const stopAt = summary.type === "branch_summary" ? summary.parentId : undefined;
	let entry = startAt && startAt !== "root" ? session.getEntry(startAt) : undefined;
	for (let scanned = 0; entry && scanned < SCAN_CAP; scanned++, entry = entry.parentId ? session.getEntry(entry.parentId) : undefined) {
		if (entry.id === stopAt) break;
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "toolResult" && message.toolName === "read") {
			if (!results.has(message.toolCallId)) results.set(message.toolCallId, { entryId: entry.id, ...(message.isError ? { isError: true } : {}) });
			continue;
		}
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type !== "toolCall" || block.name !== "read") continue;
			const result = results.get(block.id);
			if (!result) continue;
			const rawPath = (block.arguments as { path?: unknown })?.path;
			if (typeof rawPath !== "string") continue;
			const originalPath = wanted.get(normalizedPath(rawPath, cwd));
			if (!originalPath || refs[originalPath]) continue;
			refs[originalPath] = { ...result, toolCallId: block.id, argumentsText: JSON.stringify(block.arguments) };
		}
		if (Object.keys(refs).length === wanted.size) break;
	}
	return Object.keys(refs).length ? { ...files, readRefs: refs } : files;
}
