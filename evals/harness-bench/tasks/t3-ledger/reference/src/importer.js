import { LedgerError } from "./ledger.js";
function* records(csv) {
	let field = "", quoted = false, row = [], line = 1, start = 1;
	for (let i = 0; i < csv.length; i++) {
		const ch = csv[i];
		if (ch === "\n") line++;
		if (ch === '"') {
			if (quoted && csv[i + 1] === '"') { field += ch; i++; }
			else quoted = !quoted;
		} else if (quoted) field += ch;
		else if (ch === ",") { row.push(field); field = ""; }
		else if (ch === "\n") {
			yield { fields: [...row, field], line: start };
			row = []; field = ""; start = line;
		} else if (ch !== "\r") field += ch;
	}
	if (quoted) throw new LedgerError("INVALID_CSV");
	if (field || row.length) yield { fields: [...row, field], line: start };
}
export function importCsv(ledger, csv) {
	const rows = records(csv);
	if (rows.next().value?.fields.join(",") !== "txId,date,account,amount,memo") throw new LedgerError("INVALID_CSV");
	const groups = new Map();
	for (const { fields: [id, date, account, amount, memo], line } of rows) {
		if (!groups.has(id)) groups.set(id, { id, date, memo, line, lines: [] });
		groups.get(id).lines.push({ account, amount });
	}
	const result = { imported: 0, skipped: 0, errors: [] };
	for (const tx of groups.values()) {
		try { result[ledger.post(tx).created ? "imported" : "skipped"]++; }
		catch (e) { result.errors.push({ txId: tx.id, line: tx.line, code: e.code }); }
	}
	return result;
}
