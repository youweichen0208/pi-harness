// This source is evaluated inside the same one-run Docker PID namespace.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
if (process.platform!=="linux" || process.cwd()!=="/work" || process.env.HOME!=="/tmp/bench/home") throw Error("Unexpected guest");
const {processes,worktrees,branches}=JSON.parse(process.argv[1]);
function signalIfSame(row,signal) {
	if(!Number.isSafeInteger(row.pid) || row.pid<2 || row.worker || row.pid===process.pid) return;
	try {
		const fields=readFileSync("/proc/"+row.pid+"/stat","utf8").split(") ").at(-1).split(" ");
		if(fields[19] && fields[19]===row.start && fields[0]!=="Z") process.kill(row.pid,signal);
	} catch {}
}
function git(...args) {
	try {
		execFileSync("git",["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false",...args],
			{stdio:"ignore",timeout:3000});
	} catch {}
}
for(const p of processes) signalIfSame(p,"SIGTERM");
if(processes.length)await delay(150);
for(const p of processes) signalIfSame(p,"SIGKILL");
for(const line of worktrees) {
	const path=line.slice("worktree ".length);
	if(resolve(path)!==path || !path.startsWith("/tmp/") || path==="/tmp/bench" || path==="/tmp/bench/data") continue;
	git("worktree","remove","--force","--",path);
}
for(const line of branches) {
	const branch=line.replace(/^\+?\s+/,"");
	if(/^pi-subagent\/[\w./-]+$/.test(branch)) git("branch","-D","--",branch);
}
