import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { remoteSupervisor } from "../../server/remote-supervisor.js";
const exec = promisify(execFile);
const marker = "pi-test-supervisor-marker";
it.skipIf(process.platform === "win32")("does not signal an already killed process group again", async () => {
	const script = remoteSupervisor("/tmp", "printf 'partial-output'; sleep 10", 0.1, marker).replace("child=None", `original_killpg=os.killpg
kill_count=0
def checked_killpg(pid,sig):
 global kill_count
 kill_count+=1
 if kill_count>1: raise PermissionError("already killed group")
 return original_killpg(pid,sig)
os.killpg=checked_killpg
child=None`);
	const { stdout } = await exec("sh", ["-c", script]);
	expect(stdout).toContain("partial-output");
	expect(JSON.parse(stdout.slice(stdout.lastIndexOf(marker) + marker.length)).state).toBe("timed_out");
});
it.skipIf(process.platform === "win32")("reports genuine permission failures when killing a group", async () => {
	const script = remoteSupervisor("/tmp", "exit 0", 5, marker).replace("child=None", `def denied_killpg(pid,sig):
 raise PermissionError("group access denied")
os.killpg=denied_killpg
child=None`);
	await expect(exec("sh", ["-c", script])).rejects.toMatchObject({
		stdout: expect.stringContaining('"error": "group access denied"'),
	});
});
it.skipIf(process.platform === "win32")("enforces the deadline on the node and preserves partial output", async () => {
	const script = remoteSupervisor("/tmp", "printf 'partial-output'; sleep 10", 0.1, marker);
	const { stdout } = await exec("sh", ["-c", script]);
	expect(stdout).toContain("partial-output");
	const result = JSON.parse(stdout.slice(stdout.lastIndexOf(marker) + marker.length));
	expect(result.state).toBe("timed_out");
});
it.skipIf(process.platform === "win32")("uses explicit cwd and reports command failure separately", async () => {
	const { stdout } = await exec("sh", ["-c", remoteSupervisor("/tmp", "pwd; exit 7", 5, marker)]);
	expect(stdout).toContain("/tmp");
	expect(JSON.parse(stdout.slice(stdout.lastIndexOf(marker) + marker.length))).toEqual({ state: "failed", exitCode: 7 });
});
it("rejects malformed cwd, duration and marker", () => {
	expect(() => remoteSupervisor("relative", "pwd", 10, marker)).toThrow();
	expect(() => remoteSupervisor("/tmp", "pwd", -1, marker)).toThrow();
	expect(() => remoteSupervisor("/tmp", "pwd", 1, "'injection")).toThrow();
});
