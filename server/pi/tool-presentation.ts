import { jobIndex, todoList } from "./extensions/task-state.js";
import { agentIndex } from "./extensions/agent-history.js";
import { describeError } from "./ipc.js";
import type { UiMessage, UiToolDetails, UiFileResult } from "../protocol.js";

/** Explicit projection. Tool results can contain arbitrary nested provider
 * metadata, credentials or local paths that are not display fields. */
export function projectToolResult(out: UiMessage, source: Record<string, unknown>) {
	if (out.toolName === "task" && Array.isArray(source.agents)) {
		out.agents = source.agents.slice(0, 4).flatMap(value => {
			const agent = agentIndex(value);
			return agent && agent.parentToolCallId === out.toolCallId ? [agent] : [];
		});
	}
	if (out.toolName === "todo" && Array.isArray(source.phases)) {
		try { out.todos = todoList(source.phases); } catch { /* Malformed external result. */ }
	}
	if (["bash_task", "task_wait", "task_status", "task_output", "task_cancel"].includes(out.toolName ?? "") && Array.isArray(source.jobs)) {
		const job = jobIndex(source.jobs[0]);
		if (job) out.jobs = [job];
	}
	const details: UiToolDetails = {};
	for (const key of ["exitCode", "durationMs", "lines", "matchCount", "firstChangedLine"] as const) {
		const value = source[key];
		if (typeof value === "number" && Number.isSafeInteger(value)) details[key] = value;
	}
	for (const key of ["cancelled", "timedOut", "truncated"] as const) if (source[key] === true) details[key] = true;
	for (const key of ["commandId", "terminalId", "path"] as const) {
		const value = source[key];
		if (typeof value === "string") details[key] = value.slice(0, 8192);
	}
	if (source.truncation) {
		const info: NonNullable<UiToolDetails["truncation"]> = { truncated: true };
		if (typeof source.truncation === "object" && source.truncation !== null && !Array.isArray(source.truncation)) {
			const raw = source.truncation as Record<string, unknown>;
			if (typeof raw.truncatedBy === "string") info.truncatedBy = raw.truncatedBy.slice(0, 64);
			for (const key of ["totalLines", "outputLines", "totalBytes", "outputBytes"] as const) {
				if (typeof raw[key] === "number" && Number.isSafeInteger(raw[key]) && raw[key] >= 0) info[key] = raw[key];
			}
		}
		details.truncation = info;
	}
	if (typeof source.fullOutputError === "string" && source.fullOutputError.trim()) {
		details.fullOutputError = describeError(source.fullOutputError).slice(0, 1000);
	}
	if (typeof source.diff === "string") {
		details.diff = source.diff.slice(0, 200_000);
		if (details.diff !== source.diff) details.diffTruncated = true;
	}
	if (Array.isArray(source.perFileResults)) {
		const files: UiFileResult[] = [];
		let remaining = 200_000;
		for (const item of source.perFileResults.slice(0, 100)) {
			if (!item || typeof item.path !== "string" || !item.path || item.path.length > 8192) continue;
			const file: UiFileResult = { path: item.path };
			if (typeof item.diff === "string") {
				file.diff = String(item.diff).slice(0, remaining);
				remaining -= file.diff.length;
				if (file.diff !== item.diff) file.diffTruncated = true;
			}
			if (item.unchanged === true) file.unchanged = true;
			if (item.isError === true) file.isError = true;
			if (Number.isSafeInteger(item.firstChangedLine) && item.firstChangedLine > 0) file.firstChangedLine = item.firstChangedLine;
			if (["create", "update", "delete", "move"].includes(item.op)) file.op = item.op;
			if (typeof item.sourcePath === "string") file.sourcePath = item.sourcePath.slice(0, 8192);
			files.push(file);
		}
		if (files.length) details.perFileResults = files;
		if (files.length < source.perFileResults.length) details.omitted = source.perFileResults.length - files.length;
	}
	if (Object.keys(details).length) out.details = details;
}
