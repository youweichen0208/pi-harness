import type { OmpTodo, UiState } from "../../server/protocol.js";

const unfinished = (task: OmpTodo) => task.status === "pending" || task.status === "in_progress";

/** Compare committed snapshots, never the text being streamed into a plan. */
export function startsTaskList(previous: UiState, current: UiState): boolean {
	if (previous.conversationId !== current.conversationId || previous.sessionId !== current.sessionId) return false;
	// OMP restores history (including todo results) before it signals readiness.
	if (!previous.omp?.ready || !current.omp?.ready) return false;
	const before = previous.omp.activity?.todos;
	const after = current.omp.activity?.todos;
	if (!before || !after || before === after || !after.some(unfinished)) return false;
	// A final tool result can arrive in the same snapshot as session settlement.
	const committed = current.messages.length > previous.messages.length &&
		current.messages.slice(previous.messages.length).some(message => message.role === "toolResult" && message.todos?.some(unfinished));
	if (!current.isStreaming && !current.omp.activity?.pending && !committed) return false;
	if (!before.length) return true;
	// Advancing, appending to or reopening steps in the existing list should
	// respect a manual dismissal. A replacement plan can start without a clear.
	if (before.some(unfinished) && !committed) return false;
	const oldSteps = new Set(before.map(task => task.text));
	return after.every(task => !oldSteps.has(task.text));
}
