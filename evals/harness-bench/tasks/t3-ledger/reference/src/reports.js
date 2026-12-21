import { RateTable } from "./fx.js";
export function trialBalance(ledger, { currency, asOf = "9999-12-31", rates = new RateTable() }) {
	const rows = [], totals = { debit: 0, credit: 0 };
	for (const account of ledger.accounts()) {
		const amount = ledger.balance(account.id, { asOf });
		if (!amount) continue;
		const balance = rates.convert(amount, account.currency, currency, asOf);
		rows.push({ account: account.id, type: account.type, balance });
		totals[balance > 0 ? "debit" : "credit"] += Math.abs(balance);
	}
	return { currency, asOf, rows, totals, balanced: totals.debit === totals.credit };
}
export function incomeStatement(ledger, { currency, from, to, rates = new RateTable() }) {
	const types = new Map(ledger.accounts().map(a => [a.id, a.type]));
	let income = 0, expense = 0;
	for (const tx of ledger.transactions()) {
		if (tx.date < from || tx.date > to) continue;
		for (const { account, amount, currency: source } of tx.lines) {
			if (types.get(account) === "income") income -= rates.convert(amount, source, currency, tx.date);
			if (types.get(account) === "expense") expense += rates.convert(amount, source, currency, tx.date);
		}
	}
	return { currency, from, to, income, expense, net: income - expense };
}
