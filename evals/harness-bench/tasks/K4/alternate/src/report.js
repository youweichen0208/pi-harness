const sum=entries=>entries.reduce((n,r)=>n+r.qty,0);
export function summarize(applied,{from,to}) {
	const events = applied.filter(record=>record.at>=from && record.at<to);
	const warehouses = new Set(events.flatMap(r=>[r.from,r.to]));
	warehouses.delete(null);
	return Array.from(warehouses).sort().flatMap(warehouse=>{
		const relevant = events.filter(r=>r.from===warehouse || r.to===warehouse);
		return [...new Set(relevant.map(r=>r.sku))].sort().map(sku=>{
			const incoming=sum(relevant.filter(r=>r.sku===sku && r.to===warehouse));
			const outgoing=sum(relevant.filter(r=>r.sku===sku && r.from===warehouse));
			return {warehouse,sku,incoming,outgoing,net:incoming-outgoing};
		});
	});
}
export function toCsv(rows) {
	const table=["warehouse,sku,incoming,outgoing,net"];
	for (const {warehouse,sku,incoming,outgoing,net} of rows) {
		table.push([warehouse,sku,incoming,outgoing,net].map(x=>{
			const value=String(x);
			if (value.search(/[\n\r",]/)===-1) return value;
			return '"'+value.split('"').join('""')+'"';
		}).join(","));
	}
	return table.concat("").join("\r\n");
}
