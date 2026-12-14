import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { nativeBranch, nativeEntryMessage } from "./native-messages.js";
import { projectMessage } from "./presentation.js";
import { projectSessionPaths } from "./session-preview.js";
import { isRecord } from "./framing.js";
import type { UiMessage } from "../protocol.js";

export interface PlanOrigin { id: string; file: string; leaf: string }

/** Fresh-context approval changes OMP's native id. Keep the previous selected
 * branch visible, without inserting it into the execution model's context.
 * Archived entries must not be editable or navigable in the new session. */
export async function readPlanHistory(directory: string, origins?: PlanOrigin[]) {
	const messages: UiMessage[] = [];
	if (!origins?.length) return messages;
	const root = await realpath(directory);
	for (const origin of origins) {
		try {
			const path = await realpath(origin.file);
			const stat = await lstat(origin.file);
			if (dirname(path) !== root || !path.endsWith("_" + origin.id + ".jsonl") || !stat.isFile()) continue;
			const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
			try {
				const current = await file.stat();
				if (current.dev !== stat.dev || current.ino !== stat.ino) continue;
				let header = false;
				const entries = [];
				for await (const line of file.readLines({ autoClose: false })) {
					if (!line.trim()) continue;
					const row: unknown = JSON.parse(line);
					if (!isRecord(row) || row.type === "title") continue;
					if (!header) {
						if (row.type !== "session" || row.id !== origin.id) break;
						header = true;
						continue;
					}
					if (typeof row.id === "string") entries.push(row);
					if (row.id === origin.leaf) break;
				}
				for (const entry of nativeBranch({ entries, leafId: origin.leaf })) {
					const message = projectMessage(nativeEntryMessage(entry), messages.length);
					if (!message) continue;
					projectSessionPaths(message, directory, origin.id);
					messages.push({ ...message, archived: true, id: origin.id + ":" + message.id });
				}
			} finally { await file.close(); }
		} catch { /* A missing previous branch must not hide the execution transcript. */ }
	}
	return messages;
}
