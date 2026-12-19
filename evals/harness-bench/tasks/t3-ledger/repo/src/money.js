export class MoneyError extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

/** Parses a USD decimal string into integer cents. */
export function parseAmount(text) {
	const value = Number(text);
	if (!Number.isFinite(value)) throw new MoneyError("INVALID_AMOUNT", `Invalid amount: ${text}`);
	return Math.round(value * 100);
}

export function formatAmount(minor) {
	return (minor / 100).toFixed(2);
}
