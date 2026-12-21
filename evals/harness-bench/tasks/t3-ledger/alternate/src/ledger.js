import { isDeepStrictEqual } from "node:util";
import { CURRENCIES, parseAmount, formatAmount } from "./money.js";
export class LedgerError extends Error {
	constructor(code, message=code) { super(message); this.code = code; }
}
function check(valid,code) {
	if (!valid) throw new LedgerError(code);
}
export class Ledger {
	#people = new Map();
	#journal = [];
	#voids = new Set();
	openAccount({id,type,currency}) {
		check(!this.#people.has(id),"DUPLICATE_ACCOUNT");
		check(["asset","liability","equity","income","expense"].includes(type),"INVALID_ACCOUNT_TYPE");
		check(Object.hasOwn(CURRENCIES,currency),"UNKNOWN_CURRENCY");
		this.#people.set(id,{id,type,currency});
		return {id,type,currency};
	}
	accounts() { return Array.from(this.#people.keys()).sort().map(id=>({...this.#people.get(id)})); }
	transactions() { return structuredClone(this.#journal).sort((a,b)=>a.date.localeCompare(b.date)); }
	post({id,date,memo="",lines}) {
		check(Array.isArray(lines) && lines.length>=2,"INVALID_TRANSACTION");
		check(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(+new Date(date)) && new Date(date).toISOString().startsWith(date),"INVALID_DATE");
		const parsed = [];
		for (const line of lines) {
			const account = this.#people.get(line.account);
			check(account,"UNKNOWN_ACCOUNT");
			parsed.push({ account:account.id, currency:account.currency, amount:parseAmount(line.amount,account.currency) });
		}
		for (const currency of Object.keys(CURRENCIES)) {
			check(parsed.filter(p=>p.currency===currency).reduce((a,x)=>a+x.amount,0) === 0,"UNBALANCED");
		}
		const tx = {id,date,memo,lines:parsed};
		const existing = this.#journal.find(x=>x.id===id);
		check(!existing || isDeepStrictEqual(existing,tx),"IDEMPOTENCY_CONFLICT");
		if (!existing) this.#journal.push(tx);
		return {transaction:structuredClone(tx),created:!existing};
	}
	reverse(txId, {id,date}) {
		const base = this.#journal.find(tx=>tx.id===txId);
		check(base,"UNKNOWN_TRANSACTION");
		check(!this.#voids.has(txId),"ALREADY_REVERSED");
		const result = this.post({id,date,memo:"Reversal of "+txId,
			lines:base.lines.map(({account,amount,currency})=>({account,amount:formatAmount(0-amount,currency)}))});
		this.#voids.add(txId);
		return result;
	}
	balance(accountId,{asOf="9999-12-31"}={}) {
		check(this.#people.has(accountId),"UNKNOWN_ACCOUNT");
		return this.#journal.filter(tx=>tx.date<=asOf).flatMap(tx=>tx.lines)
			.filter(l=>l.account===accountId).reduce((sum,l)=>sum+l.amount,0);
	}
}
