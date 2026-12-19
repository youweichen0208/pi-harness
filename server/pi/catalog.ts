import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { JobRegistry } from "./job-registry.js";
import { PlanJournal } from "./plan-journal.js";
import { DatabaseSync } from "node:sqlite";
import { officialDirectory, readSession, sameWorkspace, validSessionId } from "./session-file.js";
import { projectSkillInvocation } from "./presentation.js";

export interface ChatIdentity {
	id: string;
	cwd: string;
	owner: string;
	created: number;
	updated: number;
	count: number;
	file?: string;
	title?: string;
	wiki?: boolean;
	documentPath?: string;
	references?: string[];
	wikiUsesChatModel?: boolean;
	interrupted?: boolean;
	activeRun?: boolean;
	planParent?: string;
	foldedUnder?: string;
	model?: { provider: string; modelId: string; thinkingLevel?: string };
}

function fromRow(row: Record<string, unknown>): ChatIdentity {
	const item = JSON.parse(String(row.metadata)) as ChatIdentity;
	if (!validSessionId(item.id) || item.id !== row.id || item.owner !== row.owner ||
		typeof item.cwd !== "string" || item.cwd !== row.cwd) throw Error("Invalid Pi conversation index");
	return item;
}

/** Harness owns only the index. Pi remains authoritative for transcript
 * contents and model choices. The index and any handoff share one database. */
export class ConversationIndex {
	readonly db: DatabaseSync;
	readonly plans: PlanJournal;
	readonly jobs: JobRegistry;
	constructor(dir: string) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(join(dir, "workbench.sqlite"), { allowExtension: false, timeout: 2000 });
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS conversations (
				owner TEXT NOT NULL, cwd TEXT NOT NULL, id TEXT NOT NULL, metadata TEXT NOT NULL,
				PRIMARY KEY (owner, id)
			);
			CREATE TABLE IF NOT EXISTS legacy_notice (owner TEXT PRIMARY KEY);
			CREATE INDEX IF NOT EXISTS conversations_id ON conversations(id);
			CREATE TABLE IF NOT EXISTS selections (
				owner TEXT NOT NULL, cwd TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (owner, cwd)
			);
		`);
		this.plans = new PlanJournal(this, dir);
		this.jobs = new JobRegistry(this.db);
	}
	noteLegacy(owner: string) {
		return this.db.prepare("INSERT OR IGNORE INTO legacy_notice(owner) VALUES (?)").run(owner).changes === 1;
	}
	transaction<T>(change: () => T): T {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = change();
			this.db.exec("COMMIT");
			return result;
		} catch (error) { this.db.exec("ROLLBACK"); throw error; }
	}
	wiki(cwd: string) {
		return this.db.prepare("SELECT * FROM conversations WHERE cwd=?").all(cwd).map(fromRow)
			.filter(item => item.wiki).sort((a, b) => b.updated - a.updated);
	}
	takeWiki(item: ChatIdentity, owner: string) {
		if (item.owner === owner) return item;
		return this.transaction(() => {
			const current = this.wiki(item.cwd).find(row => row.id === item.id && row.owner === item.owner);
			if (!current || current.activeRun) throw Error("Wiki conversation unavailable");
			this.db.prepare("DELETE FROM selections WHERE owner=? AND id=?").run(current.owner, current.id);
			this.db.prepare("DELETE FROM conversations WHERE owner=? AND id=?").run(current.owner, current.id);
			const next = { ...current, owner };
			this.save(next);
			return next;
		});
	}
	list(owner: string): ChatIdentity[] {
		return this.db.prepare("SELECT * FROM conversations WHERE owner=?").all(owner).map(fromRow);
	}
	selected(owner: string, cwd: string) {
		return this.db.prepare("SELECT id FROM selections WHERE owner=? AND cwd=?").get(owner, cwd)?.id as string | undefined;
	}
	save(item: ChatIdentity, select = false) {
		const { owner, id, cwd } = item;
		if (!owner || !validSessionId(id) || !cwd) throw Error("Invalid Pi conversation");
		const updated = this.db.prepare(`INSERT INTO conversations(owner,cwd,id,metadata) VALUES(?,?,?,?)
			ON CONFLICT(owner, id) DO UPDATE SET metadata=excluded.metadata WHERE conversations.cwd=excluded.cwd`)
			.run(owner, cwd, id, JSON.stringify(item));
		if (!updated.changes) throw Error("Pi conversation belongs to a different workspace");
		if (select) this.db.prepare("INSERT INTO selections VALUES (?,?,?) ON CONFLICT(owner,cwd) DO UPDATE SET id=excluded.id").run(owner, cwd, id);
	}
	remove(item: ChatIdentity) {
		return this.transaction(() => {
			this.db.prepare("DELETE FROM selections WHERE owner=? AND id=?").run(item.owner, item.id);
			this.db.prepare("DELETE FROM conversations WHERE owner=? AND id=?").run(item.owner, item.id);
			if (!item.planParent) return;
			const parent = this.list(item.owner).find(entry => entry.id === item.planParent && entry.foldedUnder === item.id && entry.cwd === item.cwd);
			if (!parent) return;
			delete parent.foldedUnder;
			this.save(parent);
			return parent;
		});
	}
	/** List official CLI files without claiming them until the user opens one.
	 * A project-name encoding collision must never expose another project's content. */
	discover(owner: string, cwd: string): ChatIdentity[] {
		const dir = officialDirectory(cwd);
		if (!existsSync(dir)) return [];
		const foreign = this.db.prepare("SELECT 1 FROM conversations WHERE id=? AND owner<>? LIMIT 1");
		const pending = this.db.prepare("SELECT 1 FROM plan_handoff_intents WHERE new_id=? AND phase='candidate'");
		const result: ChatIdentity[] = [];
		for (const file of readdirSync(dir, { withFileTypes: true })) {
			if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
			const path = join(dir, file.name);
			try {
				const session = readSession(path, cwd, undefined, dir);
				const { id, timestamp } = session.getHeader()!;
				if (pending.get(id) || foreign.get(id, owner)) continue;
				const messages = session.getBranch().filter(e => e.type === "message" && e.message.role !== "system");
				const first = messages.find(e => e.type === "message" && e.message.role === "user");
				const content = first?.type === "message" && first.message.role === "user" ? first.message.content : undefined;
				const preview = typeof content === "string" ? content : content?.find(p => p.type === "text")?.text;
				const displayPreview = preview ? projectSkillInvocation(preview) : undefined;
				const updated = statSync(path).mtimeMs;
				result.push({ id, file: path, created: Date.parse(timestamp) || updated, updated, owner, cwd, count: messages.length,
					title: session.getSessionName() || displayPreview?.trim().split("\n")[0]?.slice(0, 100) });
			} catch { /* An invalid, changing or foreign file stays untouched. */ }
		}
		return result.sort((a, b) => b.updated - a.updated);
	}
	claim(item: ChatIdentity) {
		this.transaction(() => {
			if (this.db.prepare("SELECT 1 FROM conversations WHERE id=? AND owner<>?").get(item.id, item.owner)) {
				throw Error("Pi conversation belongs to a different client");
			}
			if (item.file && !sameWorkspace(dirname(item.file), officialDirectory(item.cwd))) throw Error("Invalid Pi session path");
			this.save(item);
		});
	}
	close() { this.db.close(); }
}
