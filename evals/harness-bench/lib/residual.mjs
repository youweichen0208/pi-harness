// Runs inside the evaluated namespace only, after the host has frozen its patch.
// Never execute git against agent-controlled configuration on the runner host.
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
const read = path => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };
const git = args => {
	try { return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
		{ encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "pipe"] }).trim(); } catch { return ""; }
};
const processes = [];
for (const pid of readdirSync("/proc").filter(x => /^\d+$/.test(x))) {
	if (Number(pid) === process.pid || pid === "1") continue;
	const command = read("/proc/" + pid + "/cmdline").split("\0");
	if (!command[0]) continue;
	const stat = read("/proc/" + pid + "/stat").split(") ").at(-1).split(" ");
	processes.push({ pid: Number(pid), parent: Number(stat[1]), start: stat[19], name: read("/proc/" + pid + "/comm"),
		worker: command.slice(1).some(a => a.endsWith("/dist/server/pi/worker.js")) });
}
const ports = [];
for (const kind of ["tcp", "tcp6", "udp", "udp6"]) {
	for (const line of read("/proc/net/" + kind).split("\n").slice(1)) {
		const fields = line.trim().split(/\s+/);
		if (fields[3] === (kind.startsWith("tcp") ? "0A" : "07")) ports.push(kind + "/" + parseInt(fields[1].split(":")[1], 16));
	}
}
const worktrees = git(["worktree", "list", "--porcelain"]).split("\n").filter(l => l.startsWith("worktree "));
const branches = git(["branch", "--list", "pi-subagent/*"]).split("\n").filter(Boolean);
const dirtyFiles = git(["status", "--porcelain", "-uall"]).split("\n").filter(Boolean);
const cgroup = key => read("/sys/fs/cgroup/" + key);
process.stdout.write(JSON.stringify({ processes, ports, worktrees, branches, dirtyFiles,
	commits: Number(git(["rev-list", "--count", "HEAD"])), peak: Number(cgroup("memory.peak")),
	oom: Number(cgroup("memory.events").match(/oom_kill (\d+)/)?.[1] ?? 0) }));
