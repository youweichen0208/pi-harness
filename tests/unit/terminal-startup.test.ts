import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node-pty", () => ({ spawn }));
vi.mock("../../server/patch-node-pty.js", () => ({}));

function shell() {
	const pty = {
		write: vi.fn(), kill: vi.fn(),
		onData: (fn: (data: string) => void) => { pty.data = fn; },
		onExit: (fn: (exit: { exitCode: number }) => void) => { pty.exit = fn; },
		data: (_data: string) => {}, exit: (_exit: { exitCode: number }) => {},
	};
	spawn.mockReturnValueOnce(pty);
	return pty;
}

const cwd = process.cwd();
const events = vi.fn();
let manager: import("../../server/terminals.js").TerminalManager;
beforeEach(async () => {
	vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
	const { TerminalManager } = await import("../../server/terminals.js");
	vi.unstubAllGlobals();
	vi.stubEnv("PI_WEB_SHELL", "C:\\Program Files\\Git\\bin\\bash.exe");
	vi.useFakeTimers();
	manager = new TerminalManager(events, cwd);
});
afterEach(() => {
	manager?.killAll();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.useRealTimers();
	vi.clearAllMocks();
});

it("holds initial Git Bash input through split ConPTY controls, then writes it exactly once", () => {
	const pty = shell();
	manager.create("term", cwd, 80, 24, cwd);
	manager.input("term", "node pty-");
	pty.data("\x1b[2J\x1b[H\x1b]0;Git");
	manager.input("term", "probe.cjs manual\r");
	pty.data(" Bash\x07\x1b[?25");
	pty.data("h\r\n");
	expect(pty.write).not.toHaveBeenCalled();
	pty.data("\x1b[32mMINGW64\x1b[0m $ ");
	manager.input("term", "next\r");
	vi.runAllTimers();
	expect(pty.write.mock.calls.map(call => call[0])).toEqual(["node pty-probe.cjs manual\r", "next\r"]);
});

it("ignores the command banner, late output and timers from replaced or closed shells", () => {
	const first = shell(), next = shell();
	const run = (command: string) => manager.runCommand("tab", { name: "cmd", command, cwd }, 80, 24, cwd);
	run("old");
	run("new");
	first.data("$ ");
	next.data("\x1b[?2004h");
	manager.kill("tab");
	const dead = shell();
	run("cancelled");
	dead.exit({ exitCode: 1 });
	const closed = shell();
	run("closed");
	manager.kill("tab");
	vi.runAllTimers();
	for (const pty of [first, dead, closed]) expect(pty.write).not.toHaveBeenCalled();
	expect(next.write.mock.calls).toEqual([["new\r"]]);
});

it("bounds early input, supports a silent prompt and does not delay other shells", () => {
	const bash = shell();
	manager.create("term", cwd, 80, 24, cwd);
	const paste = "a".repeat(65536);
	manager.input("term", paste);
	manager.input("term", "excess\r");
	expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "notice", level: "error" }));
	expect(bash.write).not.toHaveBeenCalled();
	vi.advanceTimersByTime(3000);
	expect(bash.write.mock.calls).toEqual([[paste]]);
	vi.stubEnv("PI_WEB_SHELL", "C:\\Windows\\System32\\cmd.exe");
	const cmd = shell();
	manager.create("cmd", cwd, 80, 24, cwd);
	manager.input("cmd", "echo ready\r");
	expect(cmd.write.mock.calls).toEqual([["echo ready\r"]]);
});
