function exchanged(value,from,to,date,rates) {
	return from === to ? value : rates.convert(value,from,to,date);
}
export function trialBalance(ledger,{currency,asOf="9999-12-31",rates}) {
	const rows = ledger.accounts().flatMap(a=>{
		const raw = ledger.balance(a.id,{asOf});
		if (!raw) return [];
		const balance = exchanged(raw,a.currency,currency,asOf,rates);
		return [{account:a.id, type:a.type,balance}];
	});
	const debit = rows.reduce((sum,r)=>sum+Math.max(0,r.balance),0);
	const credit = rows.reduce((sum,r)=>sum-Math.min(0,r.balance),0);
	return {currency,asOf,rows,totals:{debit,credit},balanced:debit===credit};
}
export function incomeStatement(ledger,{currency,from,to,rates}) {
	const types = new Map(ledger.accounts().map(a=>[a.id,a.type]));
	const totals = {income:0,expense:0};
	for (const t of ledger.transactions()) {
		if (t.date<from || t.date>to) continue;
		for (const row of t.lines) {
			const kind = types.get(row.account);
			if (Object.hasOwn(totals,kind)) totals[kind]+=exchanged(row.amount,row.currency,currency,t.date,rates);
		}
	}
	const income=0-totals.income, expense=totals.expense;
	return {currency,from,to,income,expense,net:income-expense};
}
