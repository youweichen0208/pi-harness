import { sort } from "./order.js";
export function apply(records,opening=[]) {
	const stock=structuredClone(opening), applied=[],rejected=[];
	function cell(warehouse,sku) {
		let row=stock.find(r=>r.warehouse===warehouse && r.sku===sku);
		if (!row) stock.push(row={warehouse,sku,qty:0});
		return row;
	}
	for (const r of records.toSorted((a,b)=>a.at-b.at)) {
		const {id,sku,from,to,qty}=r;
		if (from && cell(from,sku).qty<qty) {
			rejected.push({id,code:"INSUFFICIENT"});
			continue;
		}
		if (from) cell(from,sku).qty-=qty;
		if (to) cell(to,sku).qty+=qty;
		applied.push(r);
	}
	return {balances:sort(stock.filter(x=>x.qty>0)),applied,rejected};
}
