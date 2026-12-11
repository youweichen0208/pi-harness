import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ChatIdentity } from "./chat.js";

/** Library-level document bindings survive closing a Wiki window and changing its browser client ID. */
export class WikiCatalog {
	private db: DatabaseSync;
	constructor(root: string) {
		mkdirSync(root, { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(join(root, "wiki.sqlite"), { allowExtension: false, timeout: 2000 });
		this.db.exec("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, metadata TEXT NOT NULL)");
	}
	save(identity: ChatIdentity) {
		this.db.prepare("INSERT INTO chats VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata WHERE chats.cwd=excluded.cwd")
			.run(identity.id, identity.cwd, JSON.stringify(identity));
	}
	list(cwd: string): ChatIdentity[] {
		return this.db.prepare("SELECT metadata FROM chats WHERE cwd=?").all(cwd)
			.map(row => JSON.parse(String(row.metadata)) as ChatIdentity).sort((a,b) => b.updated - a.updated);
	}
	remove(cwd: string, id: string) { this.db.prepare("DELETE FROM chats WHERE id=? AND cwd=?").run(id, cwd); }
	close() { this.db.close(); }
}
