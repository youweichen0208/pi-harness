import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { processIsAlive } from "../process-alive.js";
import type { ConversationIndex } from "./catalog.js";
import { systemProcesses, type ProcessControl, type ProcessIdentity } from "./job-process.js";
import { acquireSessionOwnership } from "./ownership.js";
import { officialDirectory, piPath, readSession, sameWorkspace, validSessionId } from "./session-file.js";

type Job = ProcessIdentity & { hostPid: number; jobId: string };
type Intent = { key: string; owner: string; old_id: string; new_id?: string; file?: string; prompt_hash: string };

/** Only v94 databases have these tables. Never retry an old request, edit a transcript
 * or signal a process on the strength of a stored PID alone. */
export function recoverLegacy(index: ConversationIndex, root: string, processes: ProcessControl = systemProcesses) {
	const db = index.db;
	const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
	if (tables.has("jobs")) {
		for (const job of db.prepare("SELECT * FROM jobs WHERE status='running'").all() as unknown as Job[]) {
			try {
				if (processIsAlive(job.hostPid)) continue;
				if (job.bootId && job.bootId === processes.boot() && Number.isSafeInteger(job.pid) && job.pid > 1 && job.pid === job.pgid) {
					const live = processes.inspect(job.pid, job.jobId);
					if (live?.startTime && live.startTime === job.startTime && live.pid === job.pid && live.pgid === job.pgid) {
						processes.terminate(job.pid);
					}
				}
			} catch { /* Unverifiable jobs are only marked interrupted. */ }
			db.prepare("UPDATE jobs SET status='interrupted' WHERE jobId=? AND status='running'").run(job.jobId);
		}
	}
	if (!tables.has("plan_handoff_intents")) return;
	const pending = db.prepare("SELECT * FROM plan_handoff_intents WHERE phase IN ('creating','candidate')").all();
	for (const row of pending as unknown as Intent[]) {
		const old = index.list(row.owner).find(item => item.id === row.old_id);
		if (!old) continue;
		const { new_id: id, file } = row;
		let source, destination;
		try {
			try {
				source = acquireSessionOwnership(root, old.id);
				if (id && validSessionId(id)) destination = acquireSessionOwnership(root, id);
			} catch { continue; }
			let verified = false;
			if (destination && id && file && old.file) {
				try {
					const dir = officialDirectory(old.cwd);
					if (!sameWorkspace(dirname(piPath(file)), dir) || !basename(file).endsWith(id + ".jsonl")) throw Error();
					const session = readSession(file, old.cwd, id, dir);
					const first = session.getEntries().find(e => e.type === "message" && e.message.role === "user");
					const content = first?.type === "message" && first.message.role === "user" ? first.message.content : undefined;
					const text = typeof content === "string" ? content : content?.length === 1 && content[0].type === "text" ? content[0].text : undefined;
					verified = session.getHeader()?.parentSession === old.file && !!text &&
						createHash("sha256").update(text).digest("hex") === row.prompt_hash;
				} catch { /* Preserve missing or externally modified files. */ }
			}
			index.transaction(() => {
				if (!db.prepare("UPDATE plan_handoff_intents SET phase='interrupted' WHERE key=? AND phase IN ('creating','candidate')").run(row.key).changes) return;
				index.save({ ...old, activeRun: false, interrupted: true });
				if (verified && id && file && !db.prepare("SELECT 1 FROM conversations WHERE id=?").get(id)) {
					const now = Date.now();
					index.save({ id, file, owner: old.owner, cwd: old.cwd, count: 1, title: old.title, created: now, updated: now, interrupted: true });
				}
			});
		} finally { destination?.release(); source?.release(); }
	}
}
