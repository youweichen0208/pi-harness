import type { AgentSession } from "@earendil-works/pi-coding-agent";

const revisions = new WeakMap<AgentSession, number>();
export const sessionReloadRevision = (session: AgentSession): number => revisions.get(session) ?? 0;

const pending = new WeakMap<AgentSession, Promise<void>>();

/** Join all reloads queued before admitting a new automatic run. */
export async function waitForSessionReload(session: AgentSession): Promise<void> {
	let operation: Promise<void> | undefined;
	while ((operation = pending.get(session))) await operation;
}

/** Host reload entry points share one queue per native session. A failed
 * reload is reported to its caller without poisoning later retries. */
export function reloadSession(session: AgentSession): Promise<void> {
	revisions.set(session, sessionReloadRevision(session) + 1);
	const previous = pending.get(session) ?? Promise.resolve();
	const operation = previous.catch(() => {}).then(() => session.reload());
	pending.set(session, operation);
	void operation.finally(() => {
		if (pending.get(session) === operation) pending.delete(session);
	}).catch(() => {});
	return operation;
}
