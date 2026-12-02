export const DEFAULT_TASK_SECONDS = 2 * 60 * 60;
/** A zero user limit explicitly allows a persistent task. Model timeout only shortens it. */
export function taskDeadline(startedAt: number, userSeconds = DEFAULT_TASK_SECONDS, requestedSeconds?: number): number | undefined {
	if (!Number.isSafeInteger(userSeconds) || userSeconds < 0 || userSeconds > 7 * 24 * 3600) throw new Error("Invalid user task lifetime");
	if (requestedSeconds !== undefined && (!Number.isFinite(requestedSeconds) || requestedSeconds <= 0)) throw new Error("Invalid task timeout");
	const seconds = Math.min(userSeconds || Infinity, requestedSeconds ?? Infinity);
	return Number.isFinite(seconds) ? startedAt + seconds * 1000 : undefined;
}
export function enforceTaskDeadline(deadline: number | undefined, expire: () => void): () => void {
	if (deadline === undefined) return () => {};
	const timer = setTimeout(expire, Math.max(0, deadline - Date.now()));
	timer.unref?.();
	return () => clearTimeout(timer);
}
