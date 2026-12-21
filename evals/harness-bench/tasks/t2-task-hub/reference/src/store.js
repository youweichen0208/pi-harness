import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { assertTransition, HttpError, STATUSES, validateCreateInput } from "./protocol.js";

function canonicalJson(value) {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
	const keys = Object.keys(value).sort();
	return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

function toJob(row) {
	if (!row) return undefined;
	return {
		id: row.id,
		title: row.title,
		payload: JSON.parse(row.payload_json),
		status: row.status,
		idempotencyKey: row.idempotency_key ?? null,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		startedAt: row.started_at ?? null,
		finishedAt: row.finished_at ?? null,
		durationMs: row.duration_ms ?? null,
		error: row.error ?? null,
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
				idempotency_key TEXT UNIQUE,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				started_at INTEGER,
				finished_at INTEGER,
				duration_ms INTEGER,
				error TEXT
			)
		`);
	}

	create(input, { idempotencyKey } = {}) {
		const { title, payload } = validateCreateInput(input);
		const canon = canonicalJson(payload);
		const key = typeof idempotencyKey === "string" && idempotencyKey.trim() ? idempotencyKey.trim() : null;
		if (key) {
			const existing = this.db.prepare("SELECT * FROM jobs WHERE idempotency_key = ?").get(key);
			if (existing) {
				if (existing.title === title && existing.payload_json === canon) {
					return { job: toJob(existing), created: false };
				}
				throw new HttpError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key already used with different payload");
			}
		}
		const now = Date.now();
		const id = randomUUID();
		this.db.prepare(
			"INSERT INTO jobs (id, title, payload_json, status, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
		).run(id, title, canon, "queued", key, now, now);
		return { job: this.get(id), created: true };
	}

	get(id) {
		const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
		return toJob(row);
	}

	transition(id, nextStatus, { error, now = Date.now() } = {}) {
		const current = this.get(id);
		if (!current) throw new HttpError(404, "NOT_FOUND", "Job not found");
		assertTransition(current.status, nextStatus);
		const startedAt = nextStatus === "running" && current.startedAt === null ? now : current.startedAt;
		const terminal = nextStatus === "completed" || nextStatus === "failed" || nextStatus === "cancelled";
		const finishedAt = terminal ? now : current.finishedAt;
		const durationMs = terminal && startedAt !== null ? Math.max(0, finishedAt - startedAt) : current.durationMs;
		const errVal = nextStatus === "failed" && error !== undefined ? error : current.error;
		this.db.prepare(
			"UPDATE jobs SET status = ?, updated_at = ?, started_at = ?, finished_at = ?, duration_ms = ?, error = ? WHERE id = ?"
		).run(nextStatus, now, startedAt, finishedAt, durationMs, errVal, id);
		return this.get(id);
	}

	list({ status, limit, offset = 0 } = {}) {
		if (status !== undefined && status !== "") {
			if (!STATUSES.includes(status)) throw new HttpError(400, "INVALID_STATUS", "Invalid status filter");
		}
		const where = status ? "WHERE status = ?" : "";
		const params = status ? [status] : [];
		let sql = `SELECT * FROM jobs ${where} ORDER BY created_at DESC, rowid DESC`;
		if (limit !== undefined) {
			const lim = Math.min(500, Math.max(1, Number(limit)));
			const off = Math.max(0, Number(offset) || 0);
			sql += " LIMIT ? OFFSET ?";
			params.push(lim, off);
		}
		return this.db.prepare(sql).all(...params).map(toJob);
	}

	close() {
		this.db.close();
	}
}
