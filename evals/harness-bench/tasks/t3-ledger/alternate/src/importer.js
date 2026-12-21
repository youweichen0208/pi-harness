import { LedgerError } from "./ledger.js";
function *records(text) {
	let quoted=false, values=[], field="", no=1, start=1;
	for (let i=0;i<text.length;i++) {
		const ch = text[i];
		if (ch === "\n") no++;
		if (ch === '"') {
			if (quoted && text[i+1] === '"') { field+=ch; i++; }
			else quoted=!quoted;
		} else if (quoted) field+=ch;
		else if (ch === ",") { values.push(field); field=""; }
		else if (ch === "\n") {
			yield { line:start,fields:values.concat(field) };
			start=no; field=""; values=[];
		} else if (ch !== "\r") field+=ch;
	}
	if (quoted) throw new LedgerError("INVALID_CSV");
	if (values.length || field) yield { line:start,fields:values.concat(field) };
}
export function importCsv(ledger,csv) {
	const it = records(csv);
	if (it.next().value?.fields.join(",") !== "txId,date,account,amount,memo") throw new LedgerError("INVALID_CSV");
	const groups = new Map();
	for (const {line,fields} of it) {
		if (fields.length===1 && !fields[0]) continue;
		const [id,date,account,amount,memo] = fields;
		if (!groups.has(id)) groups.set(id,{id,date,memo,lines:[],line});
		groups.get(id).lines.push({account,amount});
	}
	const result={imported:0,skipped:0,errors:[]};
	for (const group of groups.values()) {
		try { result[ledger.post(group).created ? "imported" : "skipped"]++; }
		catch (e) { result.errors.push({txId:group.id,line:group.line,code:e.code}); }
	}
	return result;
}
