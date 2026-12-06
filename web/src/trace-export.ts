import { redactExport } from "../../server/export-redaction.js";
import { summarizeTrace } from "./trace-summary.js";
import type { UiContentBlock, UiMessage, UiState, UiTraceSnapshot } from "../../server/protocol.js";
import { escapeTraceHtml, exportRun, traceHtmlStart } from "../../server/trace-html.js";
export { escapeTraceHtml } from "../../server/trace-html.js";

function exportBlock(block: UiContentBlock): string {
	const text = "text" in block ? block.text : undefined;
	if (typeof text === "string") return text;
	if (block.type === "thinking") return `[Thinking]\n${block.thinking}`;
	if (block.type === "toolCall") return `[Tool call: ${block.name}]\n${block.argumentsText ?? ""}`;
	if (block.type === "bash") return `[Bash]\n$ ${block.command}\n${block.output}`;
	if (block.type === "image") return `[Image${block.mimeType ? `: ${block.mimeType}` : ""}]`;
	return `[${block.type}]`;
}

export function traceTranscript(messages: readonly UiMessage[]): string {
	return messages.map(message => {
		const meta = [message.role, message.provider, message.model, message.timestamp ? new Date(message.timestamp).toISOString() : undefined].filter(Boolean).join(" · ");
		const body = message.content.map(exportBlock).filter(Boolean).join("\n\n");
		return `${meta}\n${body}${message.errorMessage ? `\n[Error] ${message.errorMessage}` : ""}`;
	}).join("\n\n────────────────────────\n\n");
}

export function renderTraceExportHtml(state: UiState | null, trace: UiTraceSnapshot, exportedAt = new Date().toISOString(), original = false): string {
	const redacted = redactExport({ messages: state?.messages ?? [], trace });
	trace = original ? trace : redacted.value.trace;
	const transcript = traceTranscript(original ? state?.messages ?? [] : redacted.value.messages);
	const runs = trace.runs.map(exportRun).join("");
	return `${traceHtmlStart("pi-harness session " + trace.sessionId)}<h1>pi-harness session export</h1><p>Exported ${escapeTraceHtml(exportedAt)} · Session <code>${escapeTraceHtml(trace.sessionId)}</code>${state?.conversationId ? ` · Conversation <code>${escapeTraceHtml(state.conversationId)}</code>` : ""}</p><p class="notice">${original ? "Original export: credentials have not been redacted." : `Known credentials redacted: ${escapeTraceHtml(JSON.stringify(redacted.summary))}.`} The transcript section contains message and tool content. Trace metadata contains identifiers and timing and is not anonymous.</p><section><h2>Execution trace</h2>${runs || "<p>No recorded runs.</p>"}</section><details><summary>Transcript</summary><pre>${escapeTraceHtml(transcript || "No transcript messages.")}</pre></details><details><summary>Trace summary metadata</summary><pre>${escapeTraceHtml(JSON.stringify(summarizeTrace(trace)))}</pre></details></body></html>`;
}

export function traceExportFileName(trace: UiTraceSnapshot, format: "html" | "json"): string {
	const id = trace.sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 24) || "session";
	return `pi-harness-${id}-${format === "html" ? "session.html" : "trace.json"}`;
}
