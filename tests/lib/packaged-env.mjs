import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { testEnv } from "./test-env.mjs";

// Only the test driver can use its installed Node. The application gets the
// normal system shell and core utilities, with no Node, npm or Pi on PATH.
export function packagedEnv(temp, root, executable, overrides = {}) {
	const windows = process.platform === "win32";
	const bin = join(temp, "system-tools");
	let directories;
	if (windows) {
		const system = join(process.env.SystemRoot, "System32");
		directories = [system, join(system, "WindowsPowerShell", "v1.0")];
	} else {
		mkdirSync(bin, { recursive: true });
		for (const name of ["sh", "bash", "env", "which", "cat", "ls", "ps", "kill", "stty", "uname", "tput", "id", "pwd", "date", "sleep", "dirname", "sort", "head", "tr", "sed", "grep", "awk"]) {
			const path = ["/usr/bin", "/bin"].map(dir => join(dir, name)).find(existsSync);
			if (path && !existsSync(join(bin, name))) symlinkSync(path, join(bin, name));
		}
		directories = [bin];
	}
	for (const dir of directories) {
		for (const name of ["node", "npm", "pi", "pi-harness"]) {
			for (const suffix of windows ? [".exe", ".com", ".cmd", ".bat"] : [""]) assert(!existsSync(join(dir, name + suffix)));
		}
	}
	const env = testEnv({
		...overrides, NODE_PATH: "", NODE_OPTIONS: "", ELECTRON_RUN_AS_NODE: "1",
		PI_WEB_PKG_ROOT: root, PI_WEB_NODE_RUNTIME: executable, PI_WEB_PRESERVE_PATH: "1",
	});
	for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
	env.PATH = directories.join(windows ? ";" : ":");
	if (!windows) env.SHELL = "/bin/bash";
	return env;
}
