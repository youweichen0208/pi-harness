import { isDeepStrictEqual } from "node:util";
const header="id,sku,at,qty,from,to";
function csv(line) {
	const row={};
	const fields=line.match(/(?:"(?:[^"]|"")*"|[^",]*)(?:,|$)/g);
	if (!fields || fields.length!==7 || fields.join("")!==line) throw Error("columns");
	header.split(",").forEach((name,index)=>{
		const raw=fields[index].replace(/,$/,"");
		row[name]=raw.startsWith('"')?raw.slice(1,-1).replaceAll('""','"'):raw;
	});
	if (/^\d+$/.test(row.qty)) row.qty=+row.qty;
	return row;
}
export function parseFeed(text,kind) {
	const records=[],issues=[];
	const lines=text.split(/\r?\n/);
	if (kind!=="csv" && kind!=="jsonl" || kind==="csv" && lines[0]!==header) throw Error("Unsupported");
	lines.forEach((source,i)=>{
		if (!source.trim() || kind==="csv" && i===0) return;
		try {
			const row=kind==="csv"?csv(source):JSON.parse(source);
			const x={};
			for (const k of ["id","sku","from","to"]) x[k]=row[k]===null ? null : row[k].trim() || null;
			x.qty=row.qty;
			const instant = new Date(row.at);
			if (!x.id || !x.sku || x.from===x.to || !Number.isSafeInteger(x.qty) || x.qty<=0 ||
				instant.toISOString().slice(0,19)+"Z"!==row.at) throw Error();
			x.at=+instant;
			const original=records.find(r=>r.id===x.id);
			if (!original) records.push(x);
			else if (!isDeepStrictEqual(original,x)) issues.push({line:i+1,code:"DUPLICATE"});
		} catch { issues.push({line:i+1,code:"INVALID"}); }
	});
	return {records,issues};
}
