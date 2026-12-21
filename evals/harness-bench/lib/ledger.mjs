import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { hashSeed } from "./design.mjs";
import { digest } from "./relay.mjs";

const retryable = new Set(["environment", "gateway", "drift"]);
export const slug = value => value.replace(/[^a-zA-Z0-9_.+-]+/g, "-").slice(0, 92);
export const generationOf = block => block.generation ?? 0;
export function resultId(attempt, stage) {
	return [attempt.experiment, attempt.task, attempt.model, attempt.label, attempt.repeat, stage, attempt.attempt];
}
export class Ledger {
	constructor(out, { experiment, blocks, budget }) {
		this.out = out;
		this.experiment = experiment;
		this.budget = budget;
		mkdirSync(out, { recursive: true });
		// A separate open SQLite transaction is a process lock. The OS releases
		// it on a crash. The charge journal can still commit every dispatch.
		this.owner = new DatabaseSync(join(out, "owner.sqlite"));
		try {
			this.owner.exec("BEGIN EXCLUSIVE");
			this.db = new DatabaseSync(join(out, "ledger.sqlite"));
			this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON");
			this.db.exec([
				"CREATE TABLE IF NOT EXISTS experiment(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)",
				"CREATE TABLE IF NOT EXISTS blocks(blockId TEXT, generation INTEGER, spec TEXT NOT NULL, reason TEXT, PRIMARY KEY(blockId,generation))",
				"CREATE TABLE IF NOT EXISTS jobs(blockId TEXT, generation INTEGER, label TEXT, status TEXT, PRIMARY KEY(blockId,generation,label))",
				"CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY, blockId TEXT, generation INTEGER, label TEXT, attempt INTEGER, position INTEGER, startedAt INTEGER, endedAt INTEGER, status TEXT, failure TEXT, dir TEXT UNIQUE, detail TEXT, UNIQUE(blockId,label,attempt))",
				"CREATE TABLE IF NOT EXISTS charges(requestId TEXT PRIMARY KEY, run INTEGER REFERENCES attempts(id), stage INTEGER NOT NULL, dispatchedAt INTEGER, status INTEGER, receipt TEXT)",
				"CREATE INDEX IF NOT EXISTS byRun ON charges(run)",
				"CREATE TABLE IF NOT EXISTS stages(run INTEGER REFERENCES attempts(id), stage INTEGER, artifact TEXT, PRIMARY KEY(run,stage))",
				"CREATE TABLE IF NOT EXISTS interim(round INTEGER PRIMARY KEY, decision TEXT NOT NULL, stopped INTEGER NOT NULL)",
				"CREATE TABLE IF NOT EXISTS cleanup(run INTEGER PRIMARY KEY REFERENCES attempts(id))",
			].join(";"));
			const fingerprint = digest({ experiment, blocks, budget });
			const prior = this.db.prepare("SELECT * FROM experiment").get();
			if (prior && (prior.id !== experiment || prior.fingerprint !== fingerprint)) throw Error("Resume design or budget mismatch");
			this.transaction(() => {
				if (!prior) {
					this.db.prepare("INSERT INTO experiment VALUES(?,?)").run(experiment, fingerprint);
					for (const block of blocks) this.add(block);
				}
				this.db.exec("INSERT OR IGNORE INTO cleanup SELECT id FROM attempts WHERE status='running'");
				this.interrupted = this.db.prepare("SELECT a.* FROM attempts a JOIN cleanup c ON a.id=c.run").all();
				this.db.prepare("UPDATE attempts SET endedAt=?,status='interrupted',failure='environment' WHERE status='running'").run(Date.now());
				this.db.exec("UPDATE jobs SET status='queued' WHERE status='running'");
			});
			this.spent = this.db.prepare("SELECT count(*) AS n FROM charges").get().n;
		} catch (e) { this.close(); throw e; }
	}
	transaction(fn) {
		this.db.exec("BEGIN IMMEDIATE");
		try { const value = fn(); this.db.exec("COMMIT"); return value; }
		catch (error) { this.db.exec("ROLLBACK"); throw error; }
	}
	add(b) {
		const g = generationOf(b);
		this.db.prepare("INSERT INTO blocks(blockId,generation,spec) VALUES(?,?,?)").run(b.id, g, JSON.stringify(b));
		const insert = this.db.prepare("INSERT INTO jobs VALUES(?,?,?,'queued')");
		for (const v of b.variants) insert.run(b.id, g, v.label);
	}
	pending(b) {
		const rows = this.db.prepare("SELECT label FROM jobs WHERE blockId=? AND generation=? AND status='queued'").all(b.id, generationOf(b));
		const queued = new Set(rows.map(j => j.label));
		return b.variants.filter(v => queued.has(v.label)).map(v => ({ ...v, block: b }));
	}
	start(job) {
		return this.transaction(() => {
			const { block: b, label } = job, g = generationOf(b);
			const changed = this.db.prepare("UPDATE jobs SET status='running' WHERE blockId=? AND generation=? AND label=? AND status='queued'").run(b.id, g, label);
			if (!changed.changes) throw Error("Attempt not queued");
			const attempt = this.db.prepare("SELECT count(*)+1 AS n FROM attempts WHERE blockId=? AND label=?").get(b.id, label).n;
			const position = this.db.prepare("SELECT count(*)+1 AS n FROM attempts WHERE blockId=? AND generation=?").get(b.id, g).n;
			const relative = join("cases", b.suite, b.topic, b.task, slug(b.model) + "-" + digest(b.model).slice(0, 8), label, "r" + b.repeat, "a" + attempt);
			const dir = join(this.out, relative), startedAt = Date.now();
			const { lastInsertRowid: runId } = this.db.prepare("INSERT INTO attempts(blockId,generation,label,attempt,position,startedAt,status,dir) VALUES(?,?,?,?,?,?,'running',?)")
				.run(b.id, g, label, attempt, position, startedAt, relative);
			return { experiment: this.experiment, ...b, ...job, generation: g, dir, relative, runId, position, attempt, startedAt };
		});
	}
	dispatch(run, r) {
		if (this.spent >= this.budget) throw Error("Global request budget exhausted");
		this.db.prepare("INSERT INTO charges(requestId,run,stage,dispatchedAt) VALUES(?,?,?,?)").run(r.requestId, run.runId, r.stage, r.upstreamAt ?? Date.now());
		this.spent++;
	}
	respond(r) {
		const result = this.db.prepare("UPDATE charges SET status=?,receipt=? WHERE requestId=? AND receipt IS NULL")
			.run(r.status, JSON.stringify(r), r.requestId);
		if (result.changes !== 1) throw Error("Unknown or duplicated dispatch receipt");
		// A new invocation can resume after the operator restores access.
		// The old HTTP failures still count toward the cumulative safety gate.
		if ([401,402,403].includes(r.status)) this.accessRefusal??=r.status;
	}
	stage(a, stage, artifact) {
		this.db.prepare("INSERT INTO stages VALUES(?,?,?)").run(a.runId, stage, artifact);
	}
	finish(a, { status, failure = null, ...detail }) {
		if (!["completed", "failed", "interrupted"].includes(status)) throw Error("Non-terminal attempt");
		this.transaction(() => {
			const update = this.db.prepare("UPDATE attempts SET status=?,failure=?,endedAt=?,detail=? WHERE id=? AND status='running'")
				.run(status, failure, Date.now(), JSON.stringify(detail), a.runId);
			if (!update.changes) throw Error("Attempt is already terminal");
			this.db.prepare("UPDATE jobs SET status=? WHERE blockId=? AND generation=? AND label=?")
				.run(retryable.has(failure) ? "queued" : status, a.block.id, a.generation, a.label);
		});
	}
	assess(b) {
		const g = generationOf(b);
		const invalid = this.db.prepare("SELECT label,count(*) AS n FROM attempts WHERE blockId=? AND generation=? AND failure IN ('gateway','environment','drift') GROUP BY label").all(b.id, g);
		const missing = invalid.find(x => x.n >= 3);
		const reason = missing ? "exhausted " + missing.label : invalid.length > 3 ? "more than three arms retried" : null;
		if (!reason || this.db.prepare("SELECT reason FROM blocks WHERE blockId=? AND generation=?").get(b.id, g)?.reason) return { replace: false };
		const replacement = { ...b, generation: g + 1, seed: hashSeed(b.id + "/" + b.seed + "/" + (g + 1)) };
		this.transaction(() => {
			this.db.prepare("UPDATE blocks SET reason=? WHERE blockId=? AND generation=?").run(reason, b.id, g);
			this.db.prepare("UPDATE jobs SET status='void' WHERE blockId=? AND generation=?").run(b.id, g);
			this.add(replacement);
		});
		return { replace: true, replacement, reason };
	}
	replacements() { return this.db.prepare("SELECT spec FROM blocks WHERE generation>0 AND reason IS NULL ORDER BY rowid").all().map(r => JSON.parse(r.spec)); }
	cleaned() { this.db.exec("DELETE FROM cleanup"); }
	traffic() {
		return this.db.prepare("SELECT count(*) requests, count(*) FILTER (WHERE status >= 400 AND status != 499) gatewayErrors FROM charges").get();
	}
	interims() {
		return this.db.prepare("SELECT * FROM interim ORDER BY round").all().map(row => ({
			round: row.round, stopped: !!row.stopped, decision: JSON.parse(row.decision),
		}));
	}
	recordInterim(round, decision, stopped) {
		this.transaction(() => {
			this.db.prepare("INSERT INTO interim VALUES(?,?,?)").run(round, JSON.stringify(decision), Number(stopped));
			if (!stopped) return;
			this.db.prepare(`UPDATE jobs SET status='skipped' WHERE status='queued' AND label GLOB 'H[01][01][01]' AND label!='H111'
				AND (blockId,generation) IN (SELECT blockId,generation FROM blocks WHERE json_extract(spec,'$.suite')='P3-W1'
				AND json_extract(spec,'$.repeat')>?)`).run(round);
		});
	}
	jobCount(status) { return this.db.prepare("SELECT count(*) n FROM jobs WHERE status=?").get(status).n; }
	history() {
		return this.db.prepare("SELECT a.*,b.reason FROM attempts a JOIN blocks b USING(blockId,generation) ORDER BY a.id").all();
	}
	finalAttempts() {
		return this.history().filter(a => !a.reason && !retryable.has(a.failure) && ["completed", "failed"].includes(a.status));
	}
	close() { this.db?.close(); this.owner?.close(); }
}
