import { redactExport } from "./export-redaction.js";

/** OMP HTML exports embed a single base64 JSON tree, including sub-sessions and trace. */
export function redactNativeHtml(html: string) {
	const pattern = /(<script id="session-data" type="application\/json">)([A-Za-z0-9+/=\s]+)(<\/script>)/g;
	const matches = [...html.matchAll(pattern)];
	if (matches.length !== 1) throw new Error("Unsupported native HTML export structure");
	const match = matches[0];
	const encoded = match[2].replace(/\s/g, "");
	if (!encoded || encoded.length % 4 !== 0) throw new Error("Invalid native HTML session data");
	const decoded = Buffer.from(encoded, "base64");
	if (decoded.toString("base64") !== encoded) throw new Error("Invalid native HTML session encoding");
	const data: unknown = JSON.parse(decoded.toString("utf8"));
	if (!data || typeof data !== "object" || !("entries" in data) || !Array.isArray(data.entries) || !("header" in data) || !data.header || typeof data.header !== "object") throw new Error("Unsupported native HTML session schema");
	// Scan payload and shell together so copies outside the payload are also removed.
	const shell = html.slice(0, match.index) + "<!--SESSION_PAYLOAD-->" + html.slice(match.index! + match[0].length);
	const result = redactExport({ data, shell });
	const payload = Buffer.from(JSON.stringify(result.value.data)).toString("base64");
	return { value: result.value.shell.replace("<!--SESSION_PAYLOAD-->", match[1] + payload + match[3]), summary: result.summary };
}

export function redactNativeJsonl(jsonl: string) {
	const entries: unknown[] = jsonl.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
	const result = redactExport(entries);
	return { value: result.value.map(entry => JSON.stringify(entry)).join("\n") + "\n", summary: result.summary };
}
