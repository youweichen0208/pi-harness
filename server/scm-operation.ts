import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { killPidTree } from "./process-utils.js";

const active = new Set<string>();

/** Use argv for all user input. Keep diagnostics separate from NUL-delimited Git data. */
export function runScm(cwd: string, args: string[], program: "git" | "gh" = "git", options: { raw?: boolean; allow?: number[]; combine?: boolean } = {}): Promise<string> {
	return new Promise((done, reject) => {
		const child = spawn(program, args, { cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env: {
			...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_EDITOR: "false", GIT_SEQUENCE_EDITOR: "false", GIT_SSH_COMMAND: "ssh -oBatchMode=yes",
			GH_PROMPT_DISABLED: "1", GH_HOST: "github.com", GH_NO_UPDATE_NOTIFIER: "1",
		} });
		const output: Buffer[] = [], diagnostics: Buffer[] = [];
		let bytes = 0, failure = "";
		const stop = (reason: string) => { if (failure) return; failure = reason; if (child.pid) killPidTree(child.pid); };
		const timer = setTimeout(() => stop("Git operation timed out; check repository state before retrying."), 120_000);
		const collect = (target: Buffer[]) => (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > 1024 * 1024) stop("Git output exceeded 1 MiB; check repository state.");
			else target.push(chunk);
		};
		child.stdout.on("data", collect(output));
		child.stderr.on("data", collect(options.combine ? output : diagnostics));
		child.on("error", error => {
			clearTimeout(timer);
			reject(program === "gh" && (error as NodeJS.ErrnoException).code === "ENOENT" ? Error("GH_UNAVAILABLE") : error);
		});
		child.on("close", code => {
			clearTimeout(timer);
			const text = Buffer.concat(output).toString("utf8");
			if (failure) reject(Error(failure));
			else if (code !== 0 && (code === null || !options.allow?.includes(code))) {
				const message = Buffer.concat(diagnostics).toString("utf8").trim() || text.trim();
				reject(Error(message.replace(/(https?:\/\/)[^/\s]+@/gi, "$1") || `${program} exited with code ${code}`));
			} else done(options.raw ? text : text.trim());
		});
	});
}

/** Serialize all writes across linked worktrees and recheck ownership at each write. */
export async function withScmLock<T>(cwd: string, admit: () => boolean, execute: (check: () => void) => Promise<T>): Promise<T> {
	const check = () => { if (!admit()) throw Error("Workspace unavailable"); };
	check();
	const common = await runScm(cwd, ["rev-parse", "--git-common-dir"]);
	const key = await realpath(resolve(cwd, common));
	check();
	if (active.has(key)) throw Error("Another Git operation is running for this repository");
	active.add(key);
	try { return await execute(check); }
	finally { active.delete(key); }
}

/** Fixed operations only. Never replay a failed write or invoke a shell. */
export async function scmOperation(cwd: string, action: string, branch: unknown, admit: () => boolean = () => true): Promise<string> {
	if (!["switch", "push", "pull"].includes(action)) throw Error("Invalid Git operation");
	if (action === "switch" && (typeof branch !== "string" || !branch || branch.startsWith("-") || /[\x00-\x20\x7f]/.test(branch))) throw Error("Invalid branch");
	return withScmLock(cwd, admit, async check => {
		let args = [action];
		if (action === "switch") {
			const refs = (await runScm(cwd, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"])).split("\n");
			if (refs.includes(`refs/heads/${branch}`)) args = ["switch", "--", branch as string];
			else if (refs.includes(`refs/remotes/${branch}`) && !(branch as string).endsWith("/HEAD")) args = ["switch", "--track", "--", branch as string];
			else throw Error("Branch no longer exists; refresh the branch list");
		}
		check();
		return runScm(cwd, args, "git", { combine: true });
	});
}
