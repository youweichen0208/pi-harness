import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type EntryType = "chat" | "playground" | "ssh" | "wiki";
type Identity = { id: string; workspace: string; owner: string; entry: EntryType; sessionDir: string; profile: string; version: string };

/** Records outlive RPC processes. All identity checks and state changes run under the session ownership lock. */
export class OmpSessionRegistry {
	private db: DatabaseSync;
	constructor(directory: string) {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(join(directory, "sessions.sqlite"), { allowExtension: false, timeout: 2000 });
		this.db.exec("BEGIN IMMEDIATE");
		try {
			this.db.exec(`CREATE TABLE IF NOT EXISTS sessions (
			id TEXT PRIMARY KEY, workspace TEXT NOT NULL, owner TEXT NOT NULL, entry TEXT NOT NULL,
			sessionDir TEXT NOT NULL, profile TEXT NOT NULL, version TEXT NOT NULL,
			file TEXT, pid INTEGER, hostPid INTEGER, phase TEXT NOT NULL, updatedAt INTEGER NOT NULL
		)`);
			if (!this.db.prepare("PRAGMA table_info(sessions)").all().some(c => c.name === "hostPid")) this.db.exec("ALTER TABLE sessions ADD COLUMN hostPid INTEGER");
			this.db.exec("COMMIT");
		} catch (error) { this.db.exec("ROLLBACK"); this.db.close(); throw error; }

	}
	bind(identity: Identity) {
		const { id, workspace, owner, entry, sessionDir, profile, version } = identity;
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const running = this.db.prepare("SELECT id, workspace, owner, pid, hostPid FROM sessions WHERE phase IN ('starting','rpc','handoff_pending','tui') AND id <> ?").all(id);
			const alive = (pid: unknown) => {
				if (typeof pid !== "number" || pid < 1) return false;
				try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
			};
			const live = running.filter(row => {
				if (alive(row.hostPid) || alive(row.pid)) return true;
				this.db.prepare("UPDATE sessions SET phase='interrupted',pid=NULL,hostPid=NULL WHERE id=?").run(row.id);
				return false;
			});
			if (live.length >= 24 || live.filter(r => r.workspace === workspace).length >= 8 || live.filter(r => r.owner === owner).length >= 8) throw Error("OMP runtime process quota reached");
			this.db.prepare(`INSERT INTO sessions(id,workspace,owner,entry,sessionDir,profile,version,phase,updatedAt)
				VALUES(?,?,?,?,?,?,?,'starting',?) ON CONFLICT(id) DO NOTHING`).run(id, workspace, owner, entry, sessionDir, profile, version, Date.now());
			const result = this.db.prepare(`UPDATE sessions SET version=?,phase='starting',pid=NULL,hostPid=?,updatedAt=?
				WHERE id=? AND workspace=? AND owner=? AND entry=? AND sessionDir=? AND profile=?`)
				.run(version, process.pid, Date.now(), id, workspace, owner, entry, sessionDir, profile);
			if (result.changes !== 1) throw Error("OMP conversation belongs to a different workspace, owner or profile");
			this.db.exec("COMMIT");
		} catch (error) { this.db.exec("ROLLBACK"); throw error; }
	}
	active(id: string, pid: number, file: string | null) {
		this.db.prepare("UPDATE sessions SET phase='rpc', pid=?, file=COALESCE(?,file), updatedAt=? WHERE id=?").run(pid, file, Date.now(), id);
	}
	transition(id: string, phase: "tui" | "handoff_pending", pid: number) {
		this.db.prepare("UPDATE sessions SET phase=?, pid=?, updatedAt=? WHERE id=?").run(phase, pid, Date.now(), id);
	}
	stopped(id: string, failed: boolean) {
		this.db.prepare("UPDATE sessions SET phase=?, pid=NULL, hostPid=NULL, updatedAt=? WHERE id=?").run(failed ? "interrupted" : "stopped", Date.now(), id);
	}
	close() { this.db.close(); }
}
