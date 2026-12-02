import { afterEach, expect, it, vi } from "vitest";
import { waitForTask } from "../../server/task-wait.js";
afterEach(() => vi.useRealTimers());
it("bounds waiting at 30 seconds without completing the task", async () => {
	vi.useFakeTimers();
	const pending = new Promise(() => {});
	const result = waitForTask(pending);
	await vi.advanceTimersByTimeAsync(30000);
	expect(await result).toBe("waiting");
	expect(vi.getTimerCount()).toBe(0);
	await expect(waitForTask(pending, 31)).rejects.toThrow(/30/);
});
it("returns promptly on task completion and clears its timer", async () => {
	vi.useFakeTimers();
	let done!: () => void;
	const pending = new Promise<void>(resolve => { done = resolve; });
	const result = waitForTask(pending);
	done();
	expect(await result).toBe("finished");
	expect(vi.getTimerCount()).toBe(0);
});
it("cancels only the wait and allows later reading of the task", async () => {
	vi.useFakeTimers();
	let done!: () => void;
	const pending = new Promise<void>(resolve => { done = resolve; });
	const controller = new AbortController();
	const result = waitForTask(pending, 30, controller.signal);
	controller.abort();
	await expect(result).rejects.toThrow(/cancelled/);
	expect(vi.getTimerCount()).toBe(0);
	done();
	expect(await waitForTask(pending)).toBe("finished");
});
