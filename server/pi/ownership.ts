import { createHash } from "node:crypto";
import { validSessionId } from "./session-file.js";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { writeFileAtomic } from "../private-file.js";
import { processIsAlive } from "../process-alive.js";

/** SQLite holds the process lock from before open until the final Worker
 * or CLI exits. The sidecar also protects against an orphan after host death. */
export function acquireSessionOwnership(registryDir: string, key: string) {
	if (!validSessionId(key)) throw Error("Invalid Pi session ID");
	const sessionId = createHash("sha256").update(key).digest("hex");
	const dir = join(registryDir, "ownership");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(join(dir, sessionId + ".sqlite"), { allowExtension: false, timeout: 0 });
	try {
		db.exec("BEGIN EXCLUSIVE");
	} catch (cause) {
		db.close();
		throw new Error("Could not acquire exclusive Pi session ownership", { cause });
	}
	const record = join(dir, sessionId + ".owner");
	try {
		let previous;
		try { previous = JSON.parse(readFileSync(record, "utf8")); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		if (previous !== undefined) {
			if (!Number.isSafeInteger(previous?.pid) || previous.pid < 1) throw Error("Invalid Pi ownership record");
			if (processIsAlive(previous.pid)) throw Error("Previous Pi process is still running");
		}
	} catch (error) {
		db.close();
		throw error;
	}
	let released = false;
	return {
		bind(pid: number) {
			if (released || !Number.isSafeInteger(pid) || pid < 1) throw Error("Invalid runtime ownership");
			writeFileAtomic(record, JSON.stringify({ pid }));
		},
		release() {
			if (released) return;
			try { rmSync(record, { force: true }); } finally { db.close(); released = true; }
		},
	};
}
