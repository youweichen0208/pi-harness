import { afterEach, expect, it, vi } from "vitest";
import { taskDeadline, enforceTaskDeadline } from "../../server/task-deadline.js";
afterEach(() => vi.useRealTimers());
it("defaults to two hours and models can only shorten the user limit", () => {
	expect(taskDeadline(100)).toBe(7200100);
	expect(taskDeadline(100, 7200, 9000)).toBe(7200100);
	expect(taskDeadline(100, 7200, 10)).toBe(10100);
	expect(taskDeadline(100, 0)).toBeUndefined();
	expect(taskDeadline(100, 0, 10)).toBe(10100);
});
it("expires at two hours and clears cancelled timers", async () => {
	vi.useFakeTimers(); vi.setSystemTime(0);
	const expire = vi.fn();
	enforceTaskDeadline(taskDeadline(0), expire);
	await vi.advanceTimersByTimeAsync(7199999); expect(expire).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1); expect(expire).toHaveBeenCalledOnce();
	const clear = enforceTaskDeadline(taskDeadline(Date.now()), expire); clear();
	await vi.advanceTimersByTimeAsync(7200000); expect(expire).toHaveBeenCalledOnce();
});
