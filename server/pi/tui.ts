import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { getAgentDir, getPackageDir } from "@earendil-works/pi-coding-agent";
import "../patch-node-pty.js";
import { spawn, type IPty } from "node-pty";
import { nodeEnvironment } from "./connection.js";
import { HostGate, type HostIdentity, type HostOperation, type HostRequest } from "./identity.js";
import { summarizeTerminalOutput } from "./diagnostics.js";
import { describeError, type Selection } from "./ipc.js";
import { isRecord } from "./presentation.js";
import { piProfile } from "./storage-path.js";
import { fingerprint, readSession, sameFingerprint, type FileFingerprint } from "./session-file.js";
import { receiveLines, sendLine } from "./tui-wire.js";

export interface TuiOptions {
	cols: number;
	rows: number;
	output(data: string): void;
	connected(phase: "opening" | "active"): void;
	done(runtimeId: string): void;
}

interface Binding {
	owner: HostIdentity;
	operations: ReadonlyMap<string, HostOperation>;
	file: string;
	expected: FileFingerprint;
	dataDir: string;
	model?: Selection;
	bind(pid: number): void;
}

/** The owning ManagedSession retains both its WorkerLease and its SQLite
 * transaction while the Web worker is drained, the CLI runs and the new
 * Web process initializes. The CLI has no Web host capabilities. */
export class NativeTui {
	private terminal?: IPty;
	private pipe?: Socket;
	private stopping = false;
	private force?: NodeJS.Timeout;
	private active = false;
	private replay = "";

	constructor(private options: TuiOptions) {}

	input(value: string) {
		if (!this.pipe || this.stopping) throw Error("Pi TUI is not ready");
		this.terminal?.write(value);
	}
	resize(cols: number, rows: number) { if (this.pipe) this.terminal?.resize(cols, rows); }
	get buffer() { return this.replay; }

	stop() {
		if (this.stopping) return;
		this.stopping = true;
		const terminal = this.terminal;
		if (!terminal) return;
		if (this.pipe && this.active) sendLine(this.pipe, { type: "quit" });
		else terminal.kill();
		this.force = setTimeout(() => {
			if (this.terminal === terminal) terminal.kill("SIGKILL");
		}, 8_000);
	}

	async run(binding: Binding) {
		const { owner, file, expected, operations, dataDir, model } = binding;
		const { workspace: cwd, sessionId, runtimeId } = owner;
		const gate = new HostGate(owner, operations);
		const token = randomUUID();
		const dir = process.platform === "win32" ? undefined : mkdtempSync(join(tmpdir(), "pi-pty-"));
		const address = dir ? join(dir, "ipc") : "\\\\.\\pipe\\pi-pty-" + randomUUID();
		const sockets = new Set<Socket>();
		const server = createServer(socket => {
			sockets.add(socket);
			socket.on("close", () => { sockets.delete(socket); });
			receiveLines(socket, packet => {
				if (!isRecord(packet)) return socket.destroy();
				if (!this.pipe) {
					if (packet.type !== "bind" || packet.token !== token || packet.id !== sessionId ||
						packet.pid !== this.terminal?.pid) return socket.destroy();
					this.pipe = socket;
					clearTimeout(timeout);
					sendLine(socket, { type: "bound" });
					this.options.connected("opening");
					return;
				}
				if (this.pipe !== socket) return socket.destroy();
				if (packet.type === "ready" && !this.active && packet.id === sessionId) {
					this.active = true;
					this.options.connected("active");
					return;
				}
				if (!this.active || packet.type !== "host") return socket.destroy();
				void gate.dispatch(packet as unknown as HostRequest).then(
					result => sendLine(socket, { type: "reply", id: packet.id, ok: true, result }),
					error => sendLine(socket, { type: "reply", id: packet.id, ok: false, error: describeError(error) }),
				);
			});
		});
		let timeout: NodeJS.Timeout | undefined;
		try {
			await new Promise<void>((done, fail) => {
				server.once("error", fail);
				server.listen(address, () => { server.off("error", fail); done(); });
			});
			server.on("error", () => this.stop());
			readSession(file, cwd, sessionId, dirname(file));
			if (!sameFingerprint(expected, fingerprint(file))) throw Error("Pi session changed before TUI handoff");
			if (this.stopping) return;
			const cli = join(getPackageDir(), "dist", "bundle", "cli.js");
			const extension = fileURLToPath(new URL("./extensions/tui.js", import.meta.url));
			const argv = [cli, "--offline", "--session", file, "--session-dir", dirname(file), "--extension", extension];
			if (model) argv.push("--provider", model.provider, "--model", model.modelId);
			if (model?.thinkingLevel) argv.push("--thinking", model.thinkingLevel);
			const env = nodeEnvironment({ ...process.env, TERM: "xterm-256color", PI_CODING_AGENT_DIR: piProfile(getAgentDir(), cwd, dataDir),
				PI_SKIP_VERSION_CHECK: "1", PI_HARNESS_TUI: JSON.stringify({ address, token, sessionId, runtimeId, dataDir }) });
			const terminal = this.terminal = spawn(process.execPath, argv, {
				cwd, name: "xterm-256color", cols: this.options.cols, rows: this.options.rows, env,
			});
			terminal.onData(data => {
				this.replay = (this.replay + data).slice(-256_000);
				this.options.output(data);
			});
			const ended = new Promise<{ exitCode: number; signal?: number }>(resolve => terminal.onExit(resolve));
			try { binding.bind(terminal.pid); }
			catch (error) { this.stop(); await ended; throw error; }
			timeout = setTimeout(() => { if (!this.active) this.stop(); }, 30_000);
			const status = await ended;
			if (!this.active && this.pipe && this.stopping) return;
			if (!this.active) {
				const snippet = summarizeTerminalOutput(this.replay);
				throw Error(snippet ? `Pi TUI did not bind to this session: ${snippet}` : "Pi TUI did not bind to this session");
			}
			if (status.exitCode || status.signal) {
				const snippet = summarizeTerminalOutput(this.replay, 512);
				const detail = snippet ? ` (${snippet})` : "";
				throw Error(`Pi TUI interrupted. Review the conversation before resending.${detail}`);
			}
		} finally {
			this.terminal = undefined;
			this.active = false;
			clearTimeout(timeout);
			clearTimeout(this.force);
			gate.revoke();
			for (const socket of sockets) socket.destroy();
			if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
			if (dir) rmSync(dir, { recursive: true, force: true });
			this.options.done(runtimeId);
		}
	}
}
