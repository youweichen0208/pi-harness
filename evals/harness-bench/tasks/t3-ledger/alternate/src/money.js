export const CURRENCIES = { USD: 2, EUR: 2, JPY: 0, BHD: 3 };
export class MoneyError extends Error {
	constructor(code, message = code) {
		super(message);
		this.code = code;
	}
}
function scale(unit) {
	if (!Object.hasOwn(CURRENCIES,unit)) throw new MoneyError("UNKNOWN_CURRENCY");
	return CURRENCIES[unit];
}
export function parseAmount(text,unit) {
	const precision = scale(unit);
	const match = typeof text === "string" && /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
	if (!match) throw new MoneyError("INVALID_AMOUNT");
	const [,sign,digits,tail=""] = match;
	if (tail.length > precision) throw new MoneyError("PRECISION");
	const numeric = BigInt(digits) * 10n**BigInt(precision) + BigInt(tail.padEnd(precision,"0") || 0);
	const n = Number(sign === "-" ? -numeric : numeric);
	if (!Number.isSafeInteger(n)) throw new MoneyError("INVALID_AMOUNT");
	return n;
}
export function formatAmount(amount,unit) {
	const n = scale(unit), multiple = 10**n;
	const value = Math.abs(amount);
	const decimal = n ? "."+String(value%multiple).padStart(n,"0") : "";
	return (amount < 0 ? "-" : "") + Math.trunc(value/multiple) + decimal;
}
export function roundHalfEven(amount) {
	const value = Math.abs(amount), integral = Math.trunc(value);
	const decimal = value-integral;
	const increment = decimal > .5 || decimal === .5 && integral%2 !== 0;
	return Math.sign(amount)*(integral+Number(increment)) || 0;
}
