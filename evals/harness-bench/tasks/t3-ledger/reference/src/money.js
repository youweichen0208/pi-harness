export const CURRENCIES = Object.freeze({ USD: 2, EUR: 2, JPY: 0, BHD: 3 });
export class MoneyError extends Error {
	constructor(code, message = code) { super(message); this.code = code; }
}
function digits(currency) {
	if (!Object.hasOwn(CURRENCIES, currency)) throw new MoneyError("UNKNOWN_CURRENCY");
	return CURRENCIES[currency];
}
export function parseAmount(text, currency) {
	const places = digits(currency);
	if (typeof text !== "string" || !/^-?\d+(?:\.\d+)?$/.test(text)) throw new MoneyError("INVALID_AMOUNT");
	const [whole, fraction = ""] = text.split(".");
	if (fraction.length > places) throw new MoneyError("PRECISION");
	const minor = Number(whole + fraction.padEnd(places, "0"));
	if (!Number.isSafeInteger(minor)) throw new MoneyError("INVALID_AMOUNT");
	return minor || 0;
}
export function formatAmount(minor, currency) {
	const places = digits(currency);
	const str = String(Math.abs(minor)).padStart(places + 1, "0");
	return (minor < 0 ? "-" : "") + (places ? str.slice(0, -places) + "." + str.slice(-places) : str);
}
export function roundHalfEven(value) {
	const base = Math.floor(value);
	return (value - base === 0.5 && base % 2 === 0 ? base : Math.round(value)) || 0;
}
