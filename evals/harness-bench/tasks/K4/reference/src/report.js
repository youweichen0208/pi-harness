import { sort } from "./order.js";
export function summarize(applied,{from,to}) {
	const totals=new Map();
	for (const row of applied) {
		if (row.at<from || row.at>=to) continue;
		for (const [warehouse,field] of [[row.from,"outgoing"],[row.to,"incoming"]]) {
			if (!warehouse) continue;
			const key=JSON.stringify([warehouse,row.sku]);
			const sum=totals.get(key) ?? {warehouse,sku:row.sku,incoming:0,outgoing:0,net:0};
			sum[field]+=row.qty;
			sum.net=sum.incoming-sum.outgoing;
			totals.set(key,sum);
		}
	}
	return sort(Array.from(totals.values()));
}
export function toCsv(rows) {
	const keys=["warehouse","sku","incoming","outgoing","net"];
	const field=v=>/[,"\r\n]/.test(v)?'"'+String(v).replaceAll('"','""')+'"':v;
	return keys.join(",")+"\r\n"+rows.map(r=>keys.map(k=>field(r[k])).join(",")+"\r\n").join("");
}
