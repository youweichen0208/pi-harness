import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, unlinkSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { ExecutionModel } from "../protocol.js";
import type { ChatIdentity, ConversationIndex } from "./catalog.js";
import { executionPrompt, type PlanDraft, type ReviewAction } from "./extensions/plan-state.js";
import { acquireSessionOwnership } from "./ownership.js";
import { officialDirectory, piPath, readSession, sameWorkspace, validSessionId } from "./session-file.js";

type Intent = {
	key: string;
	owner: string;
	old_id: string;
	runtime_id: string;
	plan_id: string;
	revision: number;
	strategy: "execute" | "keep" | "compact";
	phase: "creating" | "candidate" | "committed" | "interrupted";
	prompt_hash: string;
	model: string;
	new_id?: string;
	file?: string;
};
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

function candidatePath(old: ChatIdentity, id: string, path: string) {
	if (!validSessionId(id) || id === old.id || typeof path !== "string" || !basename(path).endsWith(id + ".jsonl")
		|| !sameWorkspace(dirname(piPath(path)), officialDirectory(old.cwd))) throw Error("Invalid Pi plan destination");
}

/** Exactly one admission per reviewed revision, including after a crash.
 * The text and comments stay in Pi. Only a hash of the expected new turn
 * crosses the durability boundary in this table. */
export class PlanJournal {
	constructor(private index: ConversationIndex, private root: string) {
		index.db.exec(`
			CREATE TABLE IF NOT EXISTS plan_handoff_intents (
				key TEXT PRIMARY KEY, owner TEXT NOT NULL, old_id TEXT NOT NULL, runtime_id TEXT NOT NULL,
				plan_id TEXT NOT NULL, revision INTEGER NOT NULL, strategy TEXT NOT NULL,
				prompt_hash TEXT NOT NULL, model TEXT NOT NULL, phase TEXT NOT NULL,
				new_id TEXT UNIQUE, file TEXT UNIQUE, UNIQUE(old_id, plan_id, revision)
			);
		`);
	}

	begin(old: ChatIdentity, runtimeId: string, draft: PlanDraft, action: ReviewAction, model: ExecutionModel) {
		if (!old.file || !runtimeId || draft.id !== action.reviewId || draft.revision !== action.revision
			|| !["execute", "keep", "compact"].includes(action.action) || draft.comments.length) throw Error("Invalid plan approval");
		const key = randomUUID();
		const result = this.index.db.prepare(`INSERT OR IGNORE INTO plan_handoff_intents
			(key, owner, old_id, runtime_id, plan_id, revision, strategy, prompt_hash, model, phase)
			VALUES (?,?,?,?,?,?,?,?,?,'creating')`)
			.run(key, old.owner, old.id, runtimeId, draft.id, draft.revision, action.action, digest(executionPrompt(draft)), JSON.stringify(model));
		if (!result.changes) throw Error("This plan revision has already been approved");
		return key;
	}

	private get(old: ChatIdentity, key: string) {
		const intent = this.index.db.prepare("SELECT * FROM plan_handoff_intents WHERE key=? AND owner=? AND old_id=?")
			.get(key, old.owner, old.id) as Intent | undefined;
		if (!intent) throw Error("Unknown plan approval");
		return intent;
	}

	candidate(old: ChatIdentity, key: string, id: string, file: string) {
		candidatePath(old, id, file);
		if (existsSync(file) || this.index.db.prepare("SELECT 1 FROM conversations WHERE id=?").get(id)) throw Error("Pi destination already exists");
		const result = this.index.db.prepare(`UPDATE plan_handoff_intents SET phase='candidate',new_id=?,file=?
			WHERE key=? AND owner=? AND old_id=? AND phase='creating' AND strategy='execute'`).run(id, file, key, old.owner, old.id);
		if (!result.changes) throw Error("Plan destination has expired");
	}

	finishExisting(old: ChatIdentity, key: string) {
		const result = this.index.db.prepare(`UPDATE plan_handoff_intents SET phase='committed'
			WHERE key=? AND owner=? AND old_id=? AND phase='creating' AND strategy IN ('keep','compact')`).run(key, old.owner, old.id);
		if (!result.changes) throw Error("Plan approval has expired");
	}

	abortClean(old: ChatIdentity, key: string) {
		const result = this.index.db.prepare(`UPDATE plan_handoff_intents SET phase='interrupted'
			WHERE key=? AND owner=? AND old_id=? AND phase='creating'`).run(key, old.owner, old.id);
		if (!result.changes) throw Error("Plan approval cannot be cleanly aborted");
	}

	isInterrupted(oldId: string, planId: string, revision: number): boolean {
		return !!this.index.db.prepare(`SELECT 1 FROM plan_handoff_intents
			WHERE old_id=? AND plan_id=? AND revision=? AND phase='interrupted' LIMIT 1`).get(oldId, planId, revision);
	}

	private verified(old: ChatIdentity, intent: Intent) {
		const { new_id: id, file } = intent;
		if (intent.phase !== "candidate" || !id || !file || !old.file) throw Error("Missing Pi destination");
		candidatePath(old, id, file);
		const session = readSession(file, old.cwd, id);
		if (session.getHeader()?.parentSession !== old.file) throw Error("New conversation has the wrong parent");
		const first = session.getEntries().find(entry => entry.type === "message" && entry.message.role === "user");
		if (!first || first.type !== "message" || first.message.role !== "user") return;
		const content = first.message.content;
		const text = typeof content === "string" ? content : content.length === 1 && content[0].type === "text" ? content[0].text : "";
		if (digest(text) !== intent.prompt_hash) throw Error("New conversation has a different user request");
		const fd = openSync(file, process.platform === "win32" ? "r+" : "r");
		try { fsyncSync(fd); } finally { closeSync(fd); }
		return { id, file };
	}

	commit(old: ChatIdentity, key: string, interrupted = false) {
		const intent = this.get(old, key);
		const target = this.verified(old, intent);
		if (!target) throw Error("The first user message is not on disk");
		const next: ChatIdentity = {
			...target, owner: old.owner, cwd: old.cwd, title: old.title, planParent: old.id, count: 1,
			created: Date.now(), updated: Date.now(), activeRun: !interrupted, interrupted,
			model: JSON.parse(intent.model),
		};
		const previous = { ...old, foldedUnder: next.id, activeRun: false };
		this.index.transaction(() => {
			if (this.index.db.prepare("SELECT 1 FROM conversations WHERE id=?").get(next.id)) throw Error("Pi destination is already indexed");
			this.index.save(previous);
			this.index.save(next, true);
			if (!this.index.db.prepare("UPDATE plan_handoff_intents SET phase='committed' WHERE key=? AND phase='candidate'").run(key).changes) {
				throw Error("Plan already handled");
			}
		});
		return { previous, next };
	}

	/** Called without a worker, both on startup and when the client opens.
	 * Never replay a request or alter a file whose identity is unverified. */
	recover(owner?: string) {
		const rows = this.index.db.prepare(`SELECT * FROM plan_handoff_intents WHERE phase IN ('creating','candidate')
			AND (owner=? OR ? IS NULL)`).all(owner ?? null, owner ?? null) as Intent[];
		for (const intent of rows) {
			const old = this.index.list(intent.owner).find(item => item.id === intent.old_id);
			if (!old) continue;
			let source, destination;
			try {
				try {
					source = acquireSessionOwnership(this.root, old.id);
					if (intent.new_id) destination = acquireSessionOwnership(this.root, intent.new_id);
				} catch { continue; } // A live worker holds one or both.
				const current = this.get(old, intent.key);
				if (current.phase !== "creating" && current.phase !== "candidate") continue;
				if (current.file && existsSync(current.file)) {
					if (this.verified(old, current)) { this.commit(old, intent.key, true); continue; }
					unlinkSync(current.file);
				}
				this.index.transaction(() => {
					this.index.save({ ...old, activeRun: false, interrupted: true });
					this.index.db.prepare("UPDATE plan_handoff_intents SET phase='interrupted' WHERE key=?").run(intent.key);
				});
			} catch {
				// Preserve corrupt or externally changed files for manual recovery.
				this.index.db.prepare("UPDATE plan_handoff_intents SET phase='interrupted' WHERE key=? AND phase IN ('creating','candidate')").run(intent.key);
			} finally { destination?.release(); source?.release(); }
		}
	}
}
