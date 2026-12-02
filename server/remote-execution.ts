import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { Client, ClientChannel } from "ssh2";
import { runNodeCommand } from "./node-command.js";
import { remoteSupervisor, REMOTE_SUPERVISOR_PROBE } from "./remote-supervisor.js";

export interface RemoteExecutionResult {
	state: "done" | "failed" | "timed_out" | "stopped" | "interrupted";
	output: string;
	cursor: number;
	exitCode?: number;
	error?: string;
}
export interface RemoteExecution {
	finished: Promise<RemoteExecutionResult>;
	stop(): void;
}
const capabilities = new WeakMap<Client, Promise<void>>();
async function verifySupervisor(client: Client): Promise<void> {
	let probe = capabilities.get(client);
	if (!probe) {
		probe = runNodeCommand(client, "/", REMOTE_SUPERVISOR_PROBE, 10).then(output => {
			if (!output.includes("pi-supervisor-v1")) throw new Error("Node lacks the required POSIX Python supervisor; deadline-guaranteed execution refused");
		});
		capabilities.set(client, probe);
		void probe.catch(() => capabilities.delete(client));
	}
	await probe;
}

/** Each call opens an exec channel on the captured connection, never a PTY. */
export async function startRemoteExecution(
	lease: { client: Client; assertCurrent(): void }, cwd: string, command: string,
	seconds: number | undefined, onOutput: (output: string, cursor: number) => void, signal?: AbortSignal,
): Promise<RemoteExecution> {
	const preparedAt = performance.now();
	lease.assertCurrent(); signal?.throwIfAborted();
	await verifySupervisor(lease.client);
	lease.assertCurrent(); signal?.throwIfAborted();
	if (seconds !== undefined) {
		seconds -= (performance.now() - preparedAt) / 1000;
		if (seconds <= 0) return { finished: Promise.resolve({ state: "timed_out", output: "", cursor: 0, error: "Task deadline elapsed while preparing the SSH channel" }), stop() {} };
	}
	const marker = `pi-result-${randomUUID()}`;
	const script = remoteSupervisor(cwd, command, seconds, marker);
	let channel: ClientChannel | undefined, stopped = false, settled = false;
	let output = "", cursor = 0;
	let pendingStdout = "", receipt = "";
	const delimiter = `\n${marker}`;
	const stdout = new StringDecoder("utf8"), stderr = new StringDecoder("utf8");
	let resolve!: (value: RemoteExecutionResult) => void;
	const finished = new Promise<RemoteExecutionResult>(done => { resolve = done; });
	let watchdog: ReturnType<typeof setTimeout> | undefined;
	const finish = (result: Omit<RemoteExecutionResult, "output" | "cursor">) => {
		if (settled) return;
		settled = true;
		clearTimeout(watchdog);
		lease.client.removeListener("close", disconnected);
		signal?.removeEventListener("abort", stop);
		resolve({ ...result, output, cursor });
	};
	const disconnected = () => finish({ state: "interrupted", error: "SSH connection lost; command was not replayed" });
	const append = (text: string) => {
		if (settled || !text) return;
		cursor += text.length;
		output = (output + text).slice(-65536);
		onOutput(output, cursor);
	};
	// Hold only a possible delimiter suffix. Supervisor receipts never enter user
	// output or its cursor, including when SSH splits the marker across packets.
	const appendStdout = (text: string, final = false) => {
		if (receipt) { receipt += text; return; }
		pendingStdout += text;
		const index = pendingStdout.indexOf(delimiter);
		if (index >= 0) {
			append(pendingStdout.slice(0, index));
			receipt = pendingStdout.slice(index + 1);
			pendingStdout = ""; return;
		}
		let keep = 0;
		if (!final) for (let size = 1; size < delimiter.length && size <= pendingStdout.length; size++) {
			if (delimiter.startsWith(pendingStdout.slice(-size))) keep = size;
		}
		append(pendingStdout.slice(0, pendingStdout.length - keep));
		pendingStdout = keep ? pendingStdout.slice(-keep) : "";
	};
	const stop = () => {
		if (settled) return;
		stopped = true;
		clearTimeout(watchdog);
		watchdog = setTimeout(() => {
			finish({ state: "interrupted", error: "Stop requested but no node terminal receipt; remote termination unverified" });
			channel?.close();
		}, 15_000);
		watchdog.unref();
		// The supervisor owns process-group termination. Closing the channel alone
		// is not evidence that remote child processes stopped.
		try { channel?.signal("TERM"); } catch { disconnected(); }
	};
	lease.client.once("close", disconnected);
	signal?.addEventListener("abort", stop, { once: true });
	if (signal?.aborted) stop();
	if (seconds !== undefined) {
		watchdog = setTimeout(() => {
			finish({ state: "interrupted", error: "No terminal receipt after the node deadline; remote state is unverified" });
			channel?.close();
		}, (seconds + 15) * 1000);
		watchdog.unref();
	}
	try {
		lease.client.exec(script, (error, stream) => {
			if (error) { finish({ state: "failed", error: error.message }); return; }
			channel = stream;
			if (settled) { stream.close(); return; }
			stream.on("data", (data: Buffer) => appendStdout(stdout.write(data)));
			stream.stderr.on("data", (data: Buffer) => append(stderr.write(data)));
			stream.on("error", () => disconnected());
			stream.on("close", () => {
				appendStdout(stdout.end(), true); append(stderr.end());
				if (!receipt) { finish({ state: "interrupted", error: "Remote terminal receipt missing" }); return; }
				try {
					const result: unknown = JSON.parse(receipt.slice(marker.length).trim());
					if (!result || typeof result !== "object" || !("state" in result) || !["done", "failed", "timed_out", "stopped"].includes(String(result.state))) throw new Error("Invalid terminal receipt");
					const exitCode = "exitCode" in result && typeof result.exitCode === "number" ? result.exitCode : undefined;
					finish({ state: result.state as RemoteExecutionResult["state"], exitCode, ...("error" in result && typeof result.error === "string" ? { error: result.error.slice(-1024) } : {}) });
				} catch { finish({ state: "interrupted", error: "Invalid remote terminal receipt" }); }
			});
			if (stopped) stop();
		});
	} catch (error) { finish({ state: "failed", error: (error as Error).message }); }
	return { finished, stop };
}
