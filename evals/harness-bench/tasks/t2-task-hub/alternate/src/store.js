import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { HttpError, STATUSES, validateCreateInput, assertTransition } from "./protocol.js";

const fields = "SELECT id,title,payload_json,status,created_at createdAt,updated_at updatedAt,idempotency_key idempotencyKey,started_at startedAt,finished_at finishedAt,duration_ms durationMs,error FROM jobs ";
function present(row) {
	if (!row) return;
	const { payload_json, ...job } = row;
	return { ...job, payload: JSON.parse(payload_json) };
}
export class TaskStore {
	constructor(path = ":memory:") {
		this.db = new DatabaseSync(path);
		this.db.exec("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, title TEXT, payload_json TEXT, status TEXT, created_at INT, updated_at INT)");
		const columns = this.db.prepare("PRAGMA table_info(jobs)").all();
		for (const column of ["idempotency_key TEXT","started_at INTEGER","finished_at INTEGER","duration_ms INTEGER","error TEXT"]) {
			if (!columns.some(c => c.name === column.split(" ")[0])) this.db.exec("ALTER TABLE jobs ADD COLUMN "+column);
		}
		this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS keyed ON jobs(idempotency_key)");
	}
	get(id) { return present(this.db.prepare(fields + "WHERE id=?").get(id)); }
	create(data,{ idempotencyKey } = {}) {
		const { title, payload } = validateCreateInput(data);
		const key = idempotencyKey?.trim() || null;
		const prior = present(this.db.prepare(fields + "WHERE idempotency_key=?").get(key));
		if (prior) {
			if (prior.title !== title || !isDeepStrictEqual(prior.payload,payload)) throw new HttpError(409, "IDEMPOTENCY_CONFLICT", "Key already used");
			return { job:prior, created:false };
		}
		const now = Date.now(), id = randomUUID();
		this.db.prepare("INSERT INTO jobs(id,title,payload_json,created_at,updated_at,status,idempotency_key) VALUES(?,?,?,?,?,'queued',?)")
			.run(id,title,JSON.stringify(payload),now,now,key);
		return { job:this.get(id), created:true };
	}
	transition(id, status, { error, now=Date.now() } = {}) {
		const prev = this.get(id);
		if (!prev) throw new HttpError(404, "NOT_FOUND", "Missing job");
		assertTransition(prev.status,status);
		if (status === "running") this.db.prepare("UPDATE jobs SET status=?,started_at=?,updated_at=? WHERE id=?").run(status,now,now,id);
		else this.db.prepare("UPDATE jobs SET status=?,finished_at=?,updated_at=?,duration_ms=max(0,?-started_at),error=? WHERE id=?")
			.run(status,now,now,now,status === "failed" ? error ?? null : null,id);
		return this.get(id);
	}
	list({ status,limit=500,offset=0 } = {}) {
		if (status !== undefined && !STATUSES.includes(status)) throw new HttpError(400, "INVALID_STATUS", "Unknown status");
		if (!(Number.isSafeInteger(limit) && limit > 0 && Number.isSafeInteger(offset) && offset >= 0))
			throw new HttpError(400,"INVALID_PAGE","Invalid pagination");
		return this.db.prepare(fields + "WHERE (? IS NULL OR status=?) ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?")
			.all(status ?? null,status ?? null,limit,offset).map(present);
	}
	close() { this.db.close(); }
}
