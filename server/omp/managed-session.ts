import "../patch-node-pty.js";
import { spawn as spawnPty, type IPty } from "node-pty";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { ensureOmp, ompVersion } from "#omp-runtime";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { acquireSessionOwnership } from "./ownership.js";
import { openOmpSession, type SessionBinding } from "./session.js";
import { OmpSessionRegistry, type EntryType } from "./registry.js";
import { isRecord } from "./framing.js";

export interface ManagedSessionOptions extends SessionBinding {
	id: string;
	dataDir: string;
	cwd: string;
	entry: EntryType;
	owner: string;
	workspace?: string;
	onProfile?: (directory: string) => void;
	systemPrompt?: string;
	onEvent: Parameters<typeof openOmpSession>[0]["onEvent"];
	onExit: (error: Error) => void;
}

const nativeProfileKeys = ["OMP_PROFILE", "PI_PROFILE", "PI_CONFIG_DIR", "PI_CODING_AGENT_DIR"] as const;

function profileHome(dataDir: string, entry: EntryType) {
	return entry === "chat" ? process.env.PI_WEB_OMP_HOME || homedir() : join(dataDir, "omp", "profiles", entry);
}

/** A custom native profile is unresolved until OMP itself reports its path. */
export function initialOmpProfile(dataDir: string, entry: EntryType): string {
	if (entry === "chat" && !process.env.PI_WEB_OMP_HOME && nativeProfileKeys.some(key => process.env[key] !== undefined)) return "";
	return join(profileHome(dataDir, entry), ".omp", "agent");
}

async function resolveProfile(executable: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
	// Keep profile precedence, normalization and validation in the locked CLI.
	try {
		const { stdout } = await promisify(execFile)(executable, ["config", "path"], { cwd, env, timeout: 30_000, windowsHide: true });
		const dir = stdout.replace(/\r?\n$/, "");
		if (isAbsolute(dir) && !/[\r\n\0]/.test(dir)) return dir;
	} catch { /* Do not surface arbitrary config diagnostics or fall back to another profile. */ }
	throw Error("OMP could not resolve the configured profile");
}

/** Native ordinary profile, separate agent directory and home for each restricted trust domain. */
export async function openManagedSession(options: ManagedSessionOptions) {
	const { dataDir, id, entry, cwd } = options;
	const ownership = acquireSessionOwnership(join(dataDir, "omp"), id);
	let registry: OmpSessionRegistry | undefined;
	let bound = false;
	let interrupted = false;
	let session: Awaited<ReturnType<typeof openOmpSession>> | undefined;
	try {
		const restricted = entry !== "chat";
		const home = profileHome(dataDir, entry);
		const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home };
		for (const key of ["PATH", "Path", "SystemRoot", "ComSpec", "PATHEXT", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP"])
			if (process.env[key]) env[key] = process.env[key];
		if (!restricted && !process.env.PI_WEB_OMP_HOME) {
			for (const key of [...nativeProfileKeys, "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"])
				if (process.env[key] !== undefined) env[key] = process.env[key];
		}
		const executable = await ensureOmp(process.env.PI_WEB_OMP_CACHE_DIR || join(dataDir, "omp", "runtime"));
		await mkdir(cwd, { recursive: true, mode: 0o700 });
		const agentDir = initialOmpProfile(dataDir, entry) || await resolveProfile(executable, cwd, env);
		if (restricted || process.env.PI_WEB_OMP_HOME) env.PI_CODING_AGENT_DIR = agentDir;
		options.onProfile?.(agentDir);
		registry = new OmpSessionRegistry(join(dataDir, "omp"));
		registry.bind({ id, workspace: options.workspace ?? cwd, owner: options.owner, entry, sessionDir: options.sessionDir, profile: agentDir, version: ompVersion });
		bound = true;
		await Promise.all([agentDir, options.sessionDir].map(path => mkdir(path, { recursive: true, mode: 0o700 })));
		const args = ["--mode", "rpc-ui", "--session-dir", options.sessionDir];
		if (restricted) args.push("--no-tools", "--no-extensions", "--no-skills", "--no-rules", "--no-context-files");
		if (options.systemPrompt) args.push("--system-prompt", options.systemPrompt);
		const startRpc = (resume: boolean) => openOmpSession({ executable, args, env, cwd, conversationId: id, beforeBind: ownership.bind, onEvent: options.onEvent, onExit: error => { interrupted = true; options.onExit(error); } }, { ...options, resume, optionalHostTools: !restricted });
		session = await startRpc(options.resume);
		if (restricted) {
			const allowed = new Set(options.tools.map(t => t.name));
			const inventory = session.state.dumpTools;
			if (!Array.isArray(inventory) || inventory.some(t => !isRecord(t) || typeof t.name !== "string" || !allowed.has(t.name))) {
				throw Error("OMP exposed an unauthorized tool in a restricted session");
			}
		}
		let active = session;
		const records = registry;
		records.active(id, active.transport.pid!, typeof active.state.sessionFile === "string" ? active.state.sessionFile : null);
		let closing: Promise<void> | undefined;
		let terminal: IPty | undefined;
		let exitRetry: NodeJS.Timeout | undefined;
		let handoff: Promise<void> | undefined;
		let stopping = false;
		const shutdown = async () => {
			stopping = true;
			try {
				terminal?.kill();
				await handoff?.catch(() => {});
				await active.transport.close();
				records.stopped(id, interrupted);
			}
			catch (error) { records.stopped(id, true); throw error; }
			finally { try { records.close(); } finally { ownership.release(); } }
		};
		const launchTui = async (cols: number, rows: number, onData: (data: string) => void, started: () => void) => {
			const state = (await active.transport.request("get_state")).data;
			if (!isRecord(state) || state.sessionId !== id || state.isSettled !== true || active.transport.hasPendingRequests) throw Error("Wait for the current OMP session to settle");
			if (typeof state.sessionFile !== "string" || !existsSync(state.sessionFile)) throw Error("Save the first conversation turn before opening its TUI");
			records.transition(id, "handoff_pending", active.transport.pid!);
			await active.transport.close();
			if (stopping) return;
			try {
				const pty = spawnPty(executable, ["--session-dir", options.sessionDir, "--session-id", id], { cwd, env: { ...env, TERM: "xterm-256color" }, name: "xterm-256color", cols, rows });
				terminal = pty;
				const exited = new Promise<void>(resolve => pty.onExit(() => resolve()));
				try {
					ownership.bind(pty.pid); records.transition(id, "tui", pty.pid);
					pty.onData(onData); started();
					await exited;
				} catch (error) {
					pty.kill();
					await exited;
					throw error;
				} finally {
					clearInterval(exitRetry); exitRetry = undefined;
					if (terminal === pty) terminal = undefined;
				}
			} finally {
				if (!stopping) {
					active = await startRpc(true);
					records.active(id, active.transport.pid!, state.sessionFile);
				}
			}
		};
		return {
			executable,
			get transport() { return active.transport; }, get state() { return active.state; },
			handoff(cols: number, rows: number, data: (data: string) => void, started: () => void) {
				if (restricted || closing || handoff) throw Error("OMP TUI handoff unavailable");
				handoff = launchTui(cols, rows, data, started).finally(() => { handoff = undefined; });
				return handoff;
			},
			tuiInput(data: string) { terminal?.write(data); },
			tuiResize(cols: number, rows: number) { terminal?.resize(cols, rows); },
			tuiExit() {
				if (!terminal || exitRetry) return;
				const pty = terminal;
				pty.write("\x04");
				let tries = 0;
				exitRetry = setInterval(() => {
					if (terminal !== pty || ++tries > 4) { clearInterval(exitRetry); exitRetry = undefined; return; }
					pty.write("\x04");
				}, 1000);
			},
			close() { return closing ??= shutdown(); },
		};
	} catch (error) {
		try { await session?.transport.close(); } finally {
			try { if (bound) registry?.stopped(id, true); } finally { registry?.close(); ownership.release(); }
		}
		throw error;
	}
}
