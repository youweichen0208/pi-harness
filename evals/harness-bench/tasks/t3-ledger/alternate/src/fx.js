import { CURRENCIES, MoneyError, roundHalfEven } from "./money.js";
export class RateTable {
	quotes = new Map();
	add(date, from, to, rate) {
		if (!Number.isFinite(rate) || rate<=0) throw new MoneyError("INVALID_RATE");
		const pair = from+"/"+to;
		if (!this.quotes.has(pair)) this.quotes.set(pair,new Map());
		this.quotes.get(pair).set(date,rate);
	}
	rate(from, to, date) {
		if (from===to) return 1;
		for (const key of [from+"/"+to, to+"/"+from]) {
			const map = this.quotes.get(key);
			if (!map) continue;
			const day = [...map.keys()].sort().findLast(t=>t<=date);
			if (day) return key.startsWith(from+"/") ? map.get(day) : 1/map.get(day);
		}
		throw new MoneyError("NO_RATE");
	}
	convert(amount, from, to, date) {
		const factor = this.rate(from,to,date);
		return roundHalfEven(amount*factor*10**CURRENCIES[to]/10**CURRENCIES[from]);
	}
}
