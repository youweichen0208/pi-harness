import { spawn } from "node:child_process";
import { join } from "node:path";

// Start without a shell. Only a positive host registration can release the
// command. Keep the leader verifiable even if its shell exits before a child.
let admitted = false;
process.on("disconnect", () => {
	if (!admitted) process.exit(0);
});
process.once("message", message => {
	if (typeof message !== "string" || !message || message.includes("\0")) process.exit(1);
	admitted = true;
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	const win = process.platform === "win32";
	const shell = win ? join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe") : "/bin/bash";
	const child = spawn(shell, win ? ["/d", "/s", "/c", '"' + message + '"'] : ["-c", message],
		{ stdio: ["ignore", 1, 2], windowsHide: true, windowsVerbatimArguments: win, env });
	const report = (exitCode: number) => {
		if (process.connected) process.send?.({ exitCode }, () => {});
		// The host ends this entire group. Don't race its identity check when
		// the worker disconnects after a crash.
		setTimeout(() => process.exit(0), 120000);
	};
	child.once("error", () => report(127));
	child.once("exit", code => report(code ?? 1));
});
