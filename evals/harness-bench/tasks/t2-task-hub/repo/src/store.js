import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { HttpError, validateCreateInput } from "./protocol.js";

function toJob(row) {
	if (!row) return undefined;
	return {
		id: row.id,
		title: row.title,
		payload: JSON.parse(row.payload_json),
		status: row.status,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class TaskStore {
	constructor(dbPath = ":memory:") {
		this.db = new DatabaseSync(dbPath);
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS jobs (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				payload_json TEXT NOT NULL,
				status TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			)
		`);
	}

	create(input) {
		const { title, payload } = validateCreateInput(input);
		const now = Date.now();
		const id = randomUUID();
		this.db.prepare(
			"INSERT INTO jobs (id, title, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
		).run(id, title, JSON.stringify(payload), "queued", now, now);
		return this.get(id);
	}

	get(id) {
		const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
		return toJob(row);
	}

	list() {
		const rows = this.db.prepare("SELECT * FROM jobs ORDER BY created_at DESC, rowid DESC").all();
		return rows.map(toJob);
	}

	close() {
		this.db.close();
	}
}
