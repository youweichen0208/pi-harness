export function apply(records,opening=[]) {
	const cells=new Map(), applied=[], rejected=[], balances=[];
	function area(warehouse) {
		if (!cells.has(warehouse)) cells.set(warehouse,new Map());
		return cells.get(warehouse);
	}
	for (const r of opening) area(r.warehouse).set(r.sku,r.qty);
	for (const event of [...records].sort((x,y)=>x.at-y.at)) {
		const {from,to,qty,sku,id}=event;
		const left=from && (area(from).get(sku) ?? 0)-qty;
		if (left<0) rejected.push({id,code:"INSUFFICIENT"});
		else {
			if (from) area(from).set(sku,left);
			if (to) area(to).set(sku,(area(to).get(sku) ?? 0)+qty);
			applied.push(event);
		}
	}
	for (const warehouse of [...cells.keys()].sort()) for (const sku of [...area(warehouse).keys()].sort()) {
		const qty=area(warehouse).get(sku);
		if (qty) balances.push({warehouse,sku,qty});
	}
	return {balances,applied,rejected};
}
