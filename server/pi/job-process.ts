import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isJobId } from "./extensions/task-state.js";

export interface ProcessIdentity {
	pid: number;
	pgid: number;
	startTime: string;
	bootId: string;
}
export interface ProcessControl {
	boot(): string;
	inspect(pid: number, jobId: string): Omit<ProcessIdentity, "bootId"> | undefined;
	/** Whether any process still belongs to this group. Absent where the
	 * platform cannot address a group once its leader is gone. */
	groupAlive?(pgid: number): boolean;
	terminateGraceful?(pid: number): void;
	terminate(pid: number): void;
}

function command(file: string, ...args: string[]) {
	return execFileSync(file, args, { encoding: "utf8", timeout: 6000, windowsHide: true, maxBuffer: 256 * 1024,
		env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function windows(file: string) { return join(process.env.SystemRoot || "C:\\Windows", "System32", file); }
function powershell(script: string) {
	return command(windows("WindowsPowerShell\\v1.0\\powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
		"$ErrorActionPreference='Stop'; " + script);
}

/** The leader is a pinned Node shim. An unpredictable per-launch marker in
 * its argv also disambiguates systems whose start time has second precision. */
export const systemProcesses: ProcessControl = {
	boot() {
		switch (process.platform) {
			case "linux": return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
			case "darwin": return command("/usr/sbin/sysctl", "-n", "kern.bootsessionuuid");
			case "win32": return powershell("(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks");
			default: throw Error("Unsupported job platform");
		}
	},
	inspect(pid, jobId) {
		if (!Number.isSafeInteger(pid) || pid <= 1 || !isJobId(jobId)) return;
		const marker = new RegExp("[/\\\\]job-runner\\.js\"?\\s+\"?" + jobId + "\"?$");
		switch (process.platform) {
			case "linux": {
				const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
				const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
				const args = readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\0");
				if (fields[0] === "Z" || !/^\d+$/.test(fields[19]) || Number(fields[2]) !== pid ||
					args.at(-2) !== jobId || !args.at(-3)?.endsWith("/job-runner.js")) return;
				return { pid, pgid: pid, startTime: fields[19] };
			}
			case "darwin": {
				const line = command("/bin/ps", "-ww", "-p", String(pid), "-o", "pgid=,lstart=,command=");
				const match = /^(\d+)\s+(\w+ \w+ +\d+ \d+:\d+:\d+ \d{4})\s+(.+)$/s.exec(line);
				if (!match || Number(match[1]) !== pid || !marker.test(match[3])) return;
				return { pid, pgid: pid, startTime: match[2] };
			}
			case "win32": {
				const info = powershell("$p=Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "'; $p.CreationDate.ToUniversalTime().Ticks; $p.CommandLine");
				const match = /^(\d+)\s+(.+)$/s.exec(info);
				if (!match || !marker.test(match[2])) return;
				return { pid, pgid: pid, startTime: match[1] };
			}
		}
	},
	terminateGraceful(pid) {
		if (process.platform === "win32") command(windows("taskkill.exe"), "/PID", String(pid), "/T");
		else process.kill(-pid, "SIGTERM");
	},
	...(process.platform !== "win32" && {
		groupAlive(pgid: number) {
			try { process.kill(-pgid, 0); return true; }
			catch { return false; }
		},
	}),
	terminate(pid) {
		if (process.platform === "win32") command(windows("taskkill.exe"), "/PID", String(pid), "/T", "/F");
		else process.kill(-pid, "SIGKILL");
	},
};
