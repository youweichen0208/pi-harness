export function parseKvLine(line) {
	if (typeof line !== "string") throw new TypeError("Expected a string");
	const records = [];
	const pair = /(?:^|[ \t]+)([^= \t]+)=(?:"((?:\\.|[^"\\])*)"|([^ \t]*))/g;
	for (const [, key, quoted, bare] of line.matchAll(pair)) {
		records.push([key, quoted === undefined ? bare : quoted.replace(/\\(["\\])/g, "$1")]);
	}
	return Object.fromEntries(records);
}
