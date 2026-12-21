import { CURRENCIES, MoneyError, roundHalfEven } from "./money.js";
export class RateTable {
	prices = [];
	add(date, from, to, rate) {
		if (!Number.isFinite(rate) || rate <= 0) throw new MoneyError("INVALID_RATE");
		this.prices.unshift({ date, from, to, rate });
		this.prices.sort((a, b) => b.date.localeCompare(a.date));
	}
	rate(from, to, date) {
		if (from === to) return 1;
		const find = (a, b) => this.prices.find(p => p.from === a && p.to === b && p.date <= date)?.rate;
		const direct = find(from, to);
		if (direct) return direct;
		const inverse = find(to, from);
		if (!inverse) throw new MoneyError("NO_RATE");
		return 1 / inverse;
	}
	convert(minor, from, to, date) {
		return roundHalfEven(minor / 10 ** CURRENCIES[from] * this.rate(from, to, date) * 10 ** CURRENCIES[to]);
	}
}
