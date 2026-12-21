function fields(line) {
	let value="",quoted=false;
	const result=[];
	for (let i=0; i<line.length; i++) {
		const c=line[i];
		if (c==='"') {
			if (quoted && line[i+1]==='"') { value+=c; i++; }
			else quoted=!quoted;
		} else if (c==="," && !quoted) { result.push(value); value=""; }
		else value+=c;
	}
	if (quoted || result.length!==5) throw Error("csv");
	return [...result,value];
}
const names = ["id","sku","at","qty","from","to"];
function decode(text,kind) {
	const data = kind==="csv" ? Object.fromEntries(fields(text).map((x,i)=>[names[i],x])) : JSON.parse(text);
	const id = data.id.trim(), sku=data.sku.trim(), at=Date.parse(data.at);
	const qty = kind==="csv" && /^\d+$/.test(data.qty) ? Number(data.qty) : data.qty;
	const clean = value => value === null ? null : value.trim() || null;
	const from=clean(data.from), to=clean(data.to);
	if (!id || !sku || from===to || qty<1 || !Number.isSafeInteger(qty) ||
		new Date(at).toISOString().slice(0,19)+"Z"!==data.at) throw Error("invalid");
	return {id,sku,at,qty,from,to};
}
export function parseFeed(text,kind) {
	const lines=text.split(/\r?\n/);
	if (!["jsonl","csv"].includes(kind) || kind==="csv" && lines[0]!==names.join(",")) throw Error("Invalid format");
	const seen=new Map(),issues=[];
	for (let i=kind==="csv"?1:0; i<lines.length; i++) {
		const line=i+1;
		if (!lines[i].trim()) continue;
		try {
			const record=decode(lines[i],kind);
			if (!seen.has(record.id)) seen.set(record.id,record);
			else if (JSON.stringify(record)!==JSON.stringify(seen.get(record.id))) issues.push({line,code:"DUPLICATE"});
		} catch { issues.push({line,code:"INVALID"}); }
	}
	return {records:[...seen.values()],issues};
}
