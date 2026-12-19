export function formatKvLine(record) {
	const parts = [];
	for (const [key, raw] of Object.entries(record)) {
		const value = String(raw ?? "");
		if (value === "" || /[\s"\\]/.test(value)) {
			const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
			parts.push(`${key}="${escaped}"`);
		} else {
			parts.push(`${key}=${value}`);
		}
	}
	return parts.join(" ");
}
