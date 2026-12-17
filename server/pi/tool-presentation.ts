import { jobIndex, todoList } from "./extensions/task-state.js";
import { agentIndex } from "./extensions/agent-history.js";
import type { UiMessage, UiToolDetails } from "../protocol.js";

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
	if (source.truncation) details.truncation = { truncated: true };
	if (typeof source.diff === "string") {
		details.diff = source.diff.slice(0, 200_000);
		if (details.diff !== source.diff) details.diffTruncated = true;
	}
	if (Object.keys(details).length) out.details = details;
}
