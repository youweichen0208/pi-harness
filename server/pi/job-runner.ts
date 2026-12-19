import { spawn } from "node:child_process";
import { join } from "node:path";
import { getShellConfig, SHELL_COMMAND_ENV_VAR, type ShellConfig } from "@earendil-works/pi-coding-agent";

function resolveRunnerShell(): { config?: ShellConfig; winCmd?: string } {
	try {
		return { config: getShellConfig() };
	} catch {
		if (process.platform === "win32") {
			return { winCmd: join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe") };
		}
		return { config: { shell: "/bin/sh", args: ["-c"] } };
	}
}

// Start without a shell. Only a positive host registration can release the
// command. Keep the leader verifiable even if its shell exits before a child.
let admitted = false;
let child: ReturnType<typeof spawn> | undefined;
let childExited = false;
let terminating = false;
let exitTimer: ReturnType<typeof setTimeout> | undefined;

process.on("disconnect", () => {
	if (!admitted) process.exit(0);
});
// Keep the runner alive during a graceful SIGTERM window until the child exits
// so the host can re-verify runner identity if SIGKILL fallback is needed.
// With no command received there is no child to wait for, so exit at once.
process.on("SIGTERM", () => {
	terminating = true;
	if (!admitted || childExited) {
		clearTimeout(exitTimer);
		process.exit(0);
	}
	try { child?.kill("SIGTERM"); } catch {}
});
process.once("message", message => {
	if (typeof message !== "string" || !message || message.includes("\0")) process.exit(1);
	admitted = true;
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	const resolved = resolveRunnerShell();
	let shell: string;
	let args: string[];
	let useStdin = false;
	let verbatim = false;
	if (resolved.config) {
		shell = resolved.config.shell;
		if (resolved.config.commandTransport === "env") {
			env[SHELL_COMMAND_ENV_VAR] = message;
			args = [...resolved.config.args];
		} else if (resolved.config.commandTransport === "stdin") {
			args = [...resolved.config.args];
			useStdin = true;
		} else {
			args = [...resolved.config.args, message];
		}
	} else {
		shell = resolved.winCmd!;
		args = ["/d", "/s", "/c", '"' + message + '"'];
		verbatim = true;
	}
	child = spawn(shell, args, {
		stdio: [useStdin ? "pipe" : "ignore", 1, 2],
		windowsHide: true,
		windowsVerbatimArguments: verbatim,
		env,
	});
	if (useStdin && child.stdin) {
		child.stdin.on("error", () => {});
		child.stdin.end(message + "\n");
	}
	const report = (exitCode: number) => {
		childExited = true;
		if (process.connected) process.send?.({ exitCode }, () => {});
		clearTimeout(exitTimer);
		// During graceful cancellation exit promptly so the host observes clean termination.
		// Otherwise keep the leader alive briefly so the host never races identity checks.
		exitTimer = setTimeout(() => process.exit(0), terminating ? 25 : 120000);
	};
	child.once("error", error => {
		try { process.stderr.write(`Failed to launch shell "${shell}": ${error.message}\n`); } catch {}
		report(127);
	});
	child.once("exit", code => report(code ?? 1));
});
