import { readFileSync } from "node:fs";

/** A zombie can still answer kill(pid, 0) until its parent reaps it. A
 * stopped process, an unreadable status or surviving threads must keep the lock.
 */
export function processIsAlive(pid: unknown): boolean {
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1) return false;
	try { process.kill(pid, 0); }
	catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
	if (process.platform === "linux") {
		try {
			const status = readFileSync(`/proc/${pid}/status`, "utf8");
			if (/^State:[ \t]+Z\b/m.test(status) && /^Threads:[ \t]+1$/m.test(status)) return false;
		} catch { /* Fail closed if procfs is unavailable. */ }
	}
	return true;
}
