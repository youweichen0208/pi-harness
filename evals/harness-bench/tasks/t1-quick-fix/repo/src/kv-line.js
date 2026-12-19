/**
 * Parse a single structured log line containing space-separated key=value pairs.
 * Quoted values use double quotes and support \" and \\ escapes.
 */
export function parseKvLine(line) {
	if (typeof line !== "string") throw new TypeError("line must be a string");
	const out = {};
	let i = 0;
	const n = line.length;
	while (i < n) {
		while (i < n && (line[i] === " " || line[i] === "\t")) i++;
		if (i >= n) break;
		const keyStart = i;
		while (i < n && line[i] !== "=" && line[i] !== " " && line[i] !== "\t") i++;
		const key = line.slice(keyStart, i);
		if (!key || i >= n || line[i] !== "=") {
			while (i < n && line[i] !== " " && line[i] !== "\t") i++;
			continue;
		}
		i++; // skip '='
		if (i >= n) {
			// Bug 1: drops trailing empty key= at end of line instead of recording ""
			break;
		}
		if (line[i] === '"') {
			i++; // skip opening quote
			let value = "";
			// Bug 2: does not handle \" or \\ escapes inside quoted strings
			while (i < n && line[i] !== '"') {
				value += line[i++];
			}
			if (i < n && line[i] === '"') i++;
			out[key] = value;
		} else {
			const valStart = i;
			while (i < n && line[i] !== " " && line[i] !== "\t") i++;
			out[key] = line.slice(valStart, i);
		}
	}
	return out;
}
