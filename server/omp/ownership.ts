import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { writeFileAtomic } from "../private-file.js";

/** Keep this handle through RPC drain, TUI execution and RPC rebind.
 * SQLite's OS lock is process-scoped; a suspended host cannot lose it to a stale timer.
 * A new owner still has to check OMP's external lease before opening a saved session.
 */
export function acquireSessionOwnership(registryDir: string, sessionId: string) {
	if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(sessionId)) throw Error("Invalid OMP session ID");
	const dir = join(registryDir, "ownership");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(join(dir, sessionId + ".sqlite"), { allowExtension: false, timeout: 0 });
	try {
		db.exec("BEGIN EXCLUSIVE");
	} catch (cause) {
		db.close();
		throw new Error("Could not acquire exclusive OMP session ownership", { cause });
	}
	const record = join(dir, sessionId + ".owner");
	try {
		let previous;
		try { previous = JSON.parse(readFileSync(record, "utf8")); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		if (previous !== undefined) {
			if (!Number.isSafeInteger(previous?.pid) || previous.pid < 1) throw Error("Invalid OMP ownership record");
			try {
				process.kill(previous.pid, 0);
				throw Error("Previous OMP process is still running");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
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
