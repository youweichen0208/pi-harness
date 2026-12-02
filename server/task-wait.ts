/** Wait only for an existing task; cancelling the wait never cancels its process. */
export function waitForTask(finished: Promise<unknown> | undefined, seconds = 30, signal?: AbortSignal): Promise<"finished" | "waiting"> {
	if (!Number.isFinite(seconds) || seconds < 0 || seconds > 30) return Promise.reject(new Error("Wait must be between 0 and 30 seconds"));
	if (signal?.aborted) return Promise.reject(new Error("Task wait cancelled"));
	if (!finished) return Promise.resolve("finished");
	return new Promise((resolve, reject) => {
		const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
		const abort = () => { cleanup(); reject(new Error("Task wait cancelled")); };
		const timer = setTimeout(() => { cleanup(); resolve("waiting"); }, seconds * 1000);
		signal?.addEventListener("abort", abort, { once: true });
		finished.then(() => { cleanup(); resolve("finished"); }, () => { cleanup(); resolve("finished"); });
	});
}
