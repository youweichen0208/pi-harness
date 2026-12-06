import { escapeTraceHtml, exportRun, traceHtmlStart } from "./trace-html.js";
import type { UiTraceSnapshot } from "./protocol.js";
import { open } from "node:fs/promises";
import { handoffStore } from "./handoff-store.js";
import { redactExport, type RedactionSummary, type SecretCategory } from "./export-redaction.js";

async function archivedSessionId(path: string) {
	const file = await open(path, "r");
	try {
		for await (const line of file.readLines({ autoClose: false })) {
			const header = JSON.parse(line);
			if (header?.type === "session" && typeof header.id === "string" && header.id) return header.id as string;
			break;
		}
		throw Error("Archived session header unavailable");
	} finally { await file.close(); }
}

/** Stream one detailed trace at a time. Only the session header is needed from each transcript. */
export async function writeTraceChain(path: string, dataDir: string, currentFile: string | undefined, currentId: string, format: "json" | "html",
	report: (id: string, current: boolean) => Record<string, unknown>, limit: number, owned: () => boolean) {
	const chain = currentFile ? handoffStore(dataDir).ancestors(currentFile) : [];
	const file = await open(path, "wx", 0o600);
	const summary: RedactionSummary = { counts: {}, replacements: 0 };
	let bytes = 0;
	async function write(text: string) {
		bytes += Buffer.byteLength(text);
		if (bytes > limit) throw Error("Trace export exceeds output limit");
		await file.writeFile(text);
	}
	try {
		if (format === "html") {
			await write(traceHtmlStart("pi-harness conversation trace") + `<h1>Conversation trace</h1><p>${chain.length + 1} session segments · Current session <code>${escapeTraceHtml(currentId)}</code></p>`);
		} else await write('{"format":"trace_chain","schemaVersion":1,"activeSessionId":' + JSON.stringify(currentId) + ',"sessions":[');
		for (let i = 0; i <= chain.length; i++) {
			if (!owned()) throw Error("Export conversation unavailable");
			const current = i === chain.length;
			const id = current ? currentId : await archivedSessionId(chain[i].source);
			const redacted = redactExport(report(id, current));
			if (format === "html") {
				const trace = redacted.value as unknown as UiTraceSnapshot;
				await write(`<section id="segment-${i + 1}"><h2>Segment ${i + 1}${current ? " · Current" : ""}</h2><code>${escapeTraceHtml(trace.sessionId)}</code>`);
				if (!trace.runs.length) await write("<p>No recorded runs.</p>");
				for (const run of trace.runs) await write(exportRun(run));
				await write(`<details><summary>Detailed trace metadata</summary><pre>${escapeTraceHtml(JSON.stringify(trace, null, 2))}</pre></details></section>`);
			} else await write((i ? "," : "") + JSON.stringify(redacted.value));
			summary.replacements += redacted.summary.replacements;
			for (const category of Object.keys(redacted.summary.counts) as SecretCategory[]) {
				summary.counts[category] = (summary.counts[category] ?? 0) + redacted.summary.counts[category]!;
			}
		}
		await write(format === "html" ? "</body></html>" : "]}");
		return summary;
	} finally { await file.close(); }
}
