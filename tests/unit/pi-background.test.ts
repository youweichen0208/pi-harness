import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { Background } from "../../server/pi/extensions/background.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../../server/pi/job-output.js", () => ({ JobOutput: class { close() {} } }));

it("keeps the Windows job leader outside the Worker's kill-on-close job and waits for admission", async () => {
	const leader = Object.assign(new EventEmitter(), {
		pid: 12345, stdout: new EventEmitter(), stderr: new EventEmitter(),
		connected: true, send: vi.fn(), disconnect: vi.fn(),
	});
	spawn.mockReturnValue(leader);
	const host = vi.fn().mockRejectedValue(new Error("registration denied"));
	const background = new Background("unused", host, vi.fn());
	vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
	try {
		await expect(background.start(".", "echo gated")).rejects.toThrow("registration denied");
	} finally { vi.unstubAllGlobals(); }
	const [exe, args, options] = spawn.mock.calls[0];
	expect(exe).toBe(process.execPath);
	expect(options).toMatchObject({ detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
	expect(host).toHaveBeenCalledWith("job.register", { pid: leader.pid, id: args.at(-1) });
	expect(leader.send).not.toHaveBeenCalled();
	expect(leader.disconnect).toHaveBeenCalledOnce();
});

it("names the reason a background command cannot start", async () => {
	const leader = Object.assign(new EventEmitter(), {
		pid: 23456, stdout: new EventEmitter(), stderr: new EventEmitter(),
		connected: true, send: vi.fn(), disconnect: vi.fn(),
	});
	spawn.mockClear();
	spawn.mockReturnValue(leader);
	const background = new Background("unused", vi.fn().mockResolvedValue(undefined), vi.fn());
	await expect(background.start(".", "  \n")).rejects.toThrow("must not be empty");
	await expect(background.start(".", "echo \0")).rejects.toThrow("NUL");
	await expect(background.start(".", "x".repeat(32001))).rejects.toThrow("too long");
	expect(spawn).not.toHaveBeenCalled();
	for (let i = 0; i < 8; i++) await background.start(".", `sleep ${i}`);
	await expect(background.start(".", "echo ninth")).rejects.toThrow(/At most 8 .*task_cancel/);
	expect(spawn).toHaveBeenCalledTimes(8);
	await background.shutdown();
});
