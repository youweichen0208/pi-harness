import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { size } from "./design.mjs";
import { readJson } from "./evidence.mjs";
import { verifySeal } from "./provenance.mjs";

// Opening a Ledger would acquire the writer's lock and perform recovery.
// A read transaction can safely observe the live WAL and never reads a trace.
export function readProgress(dir) {
	const manifest=readJson(join(dir,"manifest.json"));
	if(manifest.fingerprint) verifySeal(manifest);
	const {suite,experiment,mode,budget,blocks}=manifest;
	const db=new DatabaseSync(join(dir,"ledger.sqlite"),{readOnly:true});
	try {
		db.exec("BEGIN");
		if(db.prepare("SELECT id FROM experiment").get()?.id!==experiment) throw Error("Unexpected progress ledger");
		const jobs=db.prepare("SELECT j.status,count(*) n FROM jobs j JOIN blocks USING(blockId,generation) WHERE reason IS NULL GROUP BY j.status").all();
		const n=status=>jobs.find(j=>j.status===status)?.n??0;
		const totals=db.prepare("SELECT count(*) attempts,count(*) FILTER (WHERE failure IN ('gateway','environment','drift')) retryable FROM attempts").get();
		const traffic=db.prepare("SELECT count(*) requests,count(*) FILTER (WHERE receipt IS NULL) pendingReceipts,"+
			"count(*) FILTER (WHERE status>=400 AND status!=499) gatewayErrors FROM charges").get();
		const stages=db.prepare("SELECT count(*) n FROM stages s JOIN attempts a ON a.id=s.run JOIN blocks USING(blockId,generation) "+
			"WHERE reason IS NULL AND ifnull(a.failure,'') NOT IN ('gateway','environment','drift') AND a.status!='interrupted'").get().n;
		const running=db.prepare("SELECT json_extract(b.spec,'$.task') task,json_extract(b.spec,'$.model') model,a.label,"+
			"json_extract(b.spec,'$.repeat') repeat,a.attempt,max(c.stage) lastStage,count(c.run) requests,"+
			"max(0,unixepoch()-a.startedAt/1000) elapsedSeconds,max(0,unixepoch()-max(c.dispatchedAt)/1000) sinceDispatchSeconds "+
			"FROM attempts a JOIN blocks b USING(blockId,generation) LEFT JOIN charges c ON c.run=a.id WHERE a.status='running' GROUP BY a.id ORDER BY a.id").all();
		return {experiment,suite,mode,planned:size(blocks),budget,...totals,...traffic,stages,finished:n("completed")+n("failed"),
			queued:n("queued"),skipped:n("skipped"),interrupted:n("interrupted"),running};
	} finally { db.close(); }
}
