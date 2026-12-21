import { CURRENCIES, formatAmount, parseAmount } from "./money.js";

export class LedgerError extends Error {
	constructor(code) { super(code); this.code = code; }
}
export class Ledger {
	chart = new Map();
	journal = new Map();
	reversed = new Set();
	openAccount({ id, type, currency }) {
		if (!["asset", "liability", "equity", "income", "expense"].includes(type)) throw new LedgerError("INVALID_ACCOUNT_TYPE");
		if (!Object.hasOwn(CURRENCIES, currency)) throw new LedgerError("UNKNOWN_CURRENCY");
		if (this.chart.has(id)) throw new LedgerError("DUPLICATE_ACCOUNT");
		const record = { id, type, currency };
		this.chart.set(id, record);
		return record;
	}
	accounts() { return [...this.chart.values()].sort((a, b) => a.id.localeCompare(b.id)); }
	transactions() { return [...this.journal.values()].sort((a, b) => a.date.localeCompare(b.date)); }
	account(id) {
		if (!this.chart.has(id)) throw new LedgerError("UNKNOWN_ACCOUNT");
		return this.chart.get(id);
	}
	post({ id, date, memo = "", lines }) {
		if (!Array.isArray(lines) || lines.length < 2) throw new LedgerError("INVALID_TRANSACTION");
		if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
			new Date(date).toISOString().slice(0, 10) !== date) throw new LedgerError("INVALID_DATE");
		const totals = new Map();
		const entries = lines.map(line => {
			const { currency } = this.account(line.account);
			const amount = parseAmount(line.amount, currency);
			totals.set(currency, (totals.get(currency) ?? 0) + amount);
			return { account: line.account, amount, currency };
		});
		if ([...totals.values()].some(sum => sum !== 0)) throw new LedgerError("UNBALANCED");
		const transaction = { id, date, memo, lines: entries };
		const existing = this.journal.get(id);
		if (existing) {
			if (JSON.stringify(existing) !== JSON.stringify(transaction)) throw new LedgerError("IDEMPOTENCY_CONFLICT");
			return { transaction: existing, created: false };
		}
		this.journal.set(id, transaction);
		return { transaction, created: true };
	}
	reverse(txId, { id, date }) {
		const original = this.journal.get(txId);
		if (!original) throw new LedgerError("UNKNOWN_TRANSACTION");
		if (this.reversed.has(txId)) throw new LedgerError("ALREADY_REVERSED");
		const lines = original.lines.map(l => ({ account: l.account, amount: formatAmount(-l.amount, l.currency) }));
		const result = this.post({ id, date, memo: "Reversal of " + txId, lines });
		this.reversed.add(txId);
		return result;
	}
	balance(accountId, { asOf = "9999-12-31" } = {}) {
		this.account(accountId);
		let total = 0;
		for (const tx of this.journal.values()) if (tx.date <= asOf) {
			for (const line of tx.lines) if (line.account === accountId) total += line.amount;
		}
		return total;
	}
}
