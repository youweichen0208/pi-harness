/**
 * TerminalManager — workspace-owned PTY sessions (node-pty) bridged over
 * the WebSocket protocol, plus the user command list persisted in
 * `<workspaceRoot>/.pi/commands.json`.
 *
 * Each project workspace gets its own manager (see terminal-registry.ts);
 * terminals are shared across browser tabs through the session emit. A socket
 * drop does not kill them, and neither does deleting a conversation: only an
 * explicit close, an idle workspace slot being reclaimed, or server shutdown
 * releases the PTYs.
 *
 * Commands file format:
 *   { "commands": [ { "name": "dev", "command": "npm run dev", "cwd": "${pwd}" } ] }
 * `${pwd}` inside cwd/command resolves to the agent session's current working
 * directory (the same directory the agent operates in — see set_cwd).
 */
import { chmodSync, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
// MUST run before node-pty is required: rewrites the installed node-pty copies
// so their worker/agent handlers tolerate Node `--watch`'s IPC traffic (see the
// module itself for details).
import "./patch-node-pty.js";
import { spawn, type IPty } from "node-pty";

import type { CommandDef, ServerMessage, TerminalInfo } from "./protocol.js";

// ---------------------------------------------------------------------------
// .pi/commands.json
// ---------------------------------------------------------------------------

export interface CommandsFile {
	commands: CommandDef[];
}

/** Location of the command list for a project: <workspaceRoot>/.pi/commands.json */
export function commandsFilePath(workspaceRoot: string): string {
	return join(workspaceRoot, ".pi", "commands.json");
}

/** Expand ${pwd} (and ~) in a cwd/command string against the session's cwd. */
export function expandPwd(input: string, pwd: string): string {
	let out = input.replace(/\$\{pwd\}/g, pwd);
	if (out === "~") return homedir();
	if (out.startsWith("~/")) out = join(homedir(), out.slice(2));
	return out;
}

/** Resolve a command's directory: default to the session cwd, expand ${pwd}/~, resolve relative paths. */
export function resolveCommandCwd(
	cwd: string | undefined,
	pwd: string,
): string {
	if (!cwd || cwd.trim() === "") return pwd;
	const expanded = expandPwd(cwd.trim(), pwd);
	return isAbsolute(expanded) ? expanded : resolve(pwd, expanded);
}

/** Read the command list; missing file → empty list; malformed → empty list + warning text. */
export async function loadCommands(
	workspaceRoot: string,
): Promise<{ commands: CommandDef[]; path: string; warning?: string }> {
	const path = commandsFilePath(workspaceRoot);
	const { commands, warning } = await readCommandsFile(path);
	return { commands, path, warning };
}

async function readCommandsFile(
	path: string,
): Promise<{ commands: CommandDef[]; warning?: string }> {
	if (!existsSync(path)) return { commands: [] };
	let raw: string;
	try {
		raw = await readFile(path, "utf8");
	} catch (err) {
		return {
			commands: [],
			warning: `读取命令文件失败：${(err as Error).message}`,
		};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { commands: [], warning: `命令文件不是有效 JSON：${path}` };
	}
	if (Array.isArray(parsed)) {
		// Tolerate a bare array: [{name, command, cwd}]
		return {
			commands: parsed
				.filter(
					(c): c is CommandDef =>
						typeof c === "object" &&
						c !== null &&
						typeof (c as CommandDef).name === "string" &&
						typeof (c as CommandDef).command === "string",
				)
				.map((c) => ({ name: c.name, command: c.command, cwd: c.cwd })),
		};
	}
	const obj = parsed as { commands?: unknown };
	if (obj && Array.isArray(obj.commands)) {
		return {
			commands: obj.commands
				.filter(
					(c): c is CommandDef =>
						typeof c === "object" &&
						c !== null &&
						typeof (c as CommandDef).name === "string" &&
						typeof (c as CommandDef).command === "string",
				)
				.map((c) => ({ name: c.name, command: c.command, cwd: c.cwd })),
		};
	}
	return { commands: [], warning: `命令文件格式不正确：${path}` };
}

/** Persist the command list, creating .pi/ if needed. */
export async function saveCommandsFile(
	workspaceRoot: string,
	commands: CommandDef[],
): Promise<{ path: string; error?: string }> {
	const path = commandsFilePath(workspaceRoot);
	try {
		await mkdir(join(workspaceRoot, ".pi"), { recursive: true });
		const payload: CommandsFile = { commands };
		await writeFile(path, JSON.stringify(payload, null, 2) + "\n", "utf8");
		return { path };
	} catch (err) {
		return { path, error: `保存命令文件失败：${(err as Error).message}` };
	}
}

// ---------------------------------------------------------------------------
// TerminalManager
// ---------------------------------------------------------------------------

interface TermEntry {
	id: string;
	pty: IPty;
	title: string;
	cwd: string;
	cols: number;
	rows: number;
	exited: boolean;
	exitCode: number | null;
	command?: CommandDef;
	/** Append-only output window. The cursor is an absolute character offset. */
	output: string;
	outputOffset: number;
	waiters: Set<() => void>;
	/** Coalesced outbound output (see OUTPUT_FLUSH_MS) not yet sent to the browser. */
	pendingOut: string;
	/** Timer for the coalescing window; null = nothing pending. */
	flushTimer: ReturnType<typeof setTimeout> | null;
	startup?: { input: string; prefix: string; timer: NodeJS.Timeout };
}

const isWindows = process.platform === "win32";
const MAX_TERMINALS = 16;
/** Coalescing window for terminal_output WS messages (one animation frame). */
const OUTPUT_FLUSH_MS = 16;
const MAX_TERMINAL_HISTORY = 32;
const MAX_OUTPUT = 200_000;
const MAX_INPUT = 64 * 1024;
const MAX_ID = 80;

// ---------------------------------------------------------------------------
// 终端接管 bash（terminal-backed bash tool）
// ---------------------------------------------------------------------------

/** 去掉 ANSI 转义序列（OSC/CSI/其余 ESC 序列）与孤立 CR（进度条重绘），
 *  让 PTY 回显变成 bash 工具风格的纯文本。 */
export function stripAnsi(s: string): string {
	return s
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // OSC（标题/超链接等）
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "") // CSI（颜色/光标/清屏等）
		.replace(/\x1b[@-_]/g, "") // 其余单字符 ESC 序列
		.replace(/\r(?!\n)/g, ""); // 孤立 CR（进度条原地重绘）
}

// ConPTY can emit a screen clear and title before Git Bash initializes
// its line editor. Wait for bracketed paste mode or printable shell output.
// CSI and OSC sequences can arrive split between data events.
function bashStarted(prefix: string): boolean {
	if (prefix.includes("\x1b[?2004h")) return true;
	const complete = prefix.replace(/\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$/, "");
	return stripAnsi(complete).trim().length > 0;
}

/** `-i` makes bash interactive; cmd.exe / powershell.exe are interactive on their own. */
function bashArgs(shell: string): string[] {
	return /[\\/]bash(\.exe)?$/i.test(shell) ? ["-i"] : [];
}

/**
 * Interactive shell for PTYs.
 * - Windows: prefer bash — it matches the SDK's bash tool, so the agent and
 *   the terminal speak the same shell language (no more PowerShell/bash
 *   混用 that leaves heredocs / `&&` / `<<` hanging or erroring). Order:
 *   1. PI_WEB_SHELL (explicit override)
 *   2. $SHELL when it exists on disk (user launched from a Git Bash session)
 *   3. Git Bash install paths (ProgramFiles / ProgramFiles(x86))
 *   4. busybox-w32 fallback in <home>/.pi-web/bin/bash.exe (ensure-bash.ts
 *      downloads it automatically when 2–3 are absent)
 *   5. $COMSPEC (cmd.exe — always set)
 *   6. powershell.exe (last resort)
 * - POSIX: the user's login shell, falling back to bash.
 * Resolved per terminal spawn (not at module load) so a busybox download that
 * finishes after startup is picked up by the next terminal.
 */
function resolveShell(): { shell: string; args: string[] } {
	if (isWindows) {
		const explicit = process.env.PI_WEB_SHELL;
		if (explicit) return { shell: explicit, args: bashArgs(explicit) };
		const she = process.env.SHELL;
		if (she && existsSync(she)) return { shell: she, args: bashArgs(she) };
		const pf = process.env.ProgramFiles;
		const pf86 = process.env["ProgramFiles(x86)"];
		for (const cand of [
			pf ? join(pf, "Git", "bin", "bash.exe") : "",
			pf86 ? join(pf86, "Git", "bin", "bash.exe") : "",
		]) {
			if (cand && existsSync(cand)) return { shell: cand, args: ["-i"] };
		}
		const busybox = join(homedir(), ".pi-web", "bin", "bash.exe");
		if (existsSync(busybox)) return { shell: busybox, args: ["-i"] };
		return { shell: process.env.COMSPEC || "powershell.exe", args: [] };
	}
	return { shell: process.env.SHELL || "bash", args: ["-i"] };
}

/**
 * Shell for the terminal-backed bash tool ('ai-bash'): ALWAYS bash, never the
 * user's login shell (often zsh on macOS, whose `read -p` etc. diverge from
 * the bash semantics models write). Windows already prefers Git Bash/busybox
 * bash; on posix pick $SHELL when it is bash, else plain `bash`.
 */
function resolveBashShell(): { shell: string; args: string[] } {
	if (isWindows) {
		const pf = process.env.ProgramFiles;
		const pf86 = process.env["ProgramFiles(x86)"];
		for (const cand of [
			pf ? join(pf, "Git", "bin", "bash.exe") : "",
			pf86 ? join(pf86, "Git", "bin", "bash.exe") : "",
		]) {
			if (cand && existsSync(cand)) return { shell: cand, args: ["-i"] };
		}
		const busybox = join(homedir(), ".pi-web", "bin", "bash.exe");
		if (existsSync(busybox)) return { shell: busybox, args: ["-i"] };
	}
	const she = process.env.SHELL;
	if (she && she.endsWith("bash") && existsSync(she)) {
		return { shell: she, args: ["-i"] };
	}
	return { shell: "bash", args: ["-i"] };
}

/**
 * Environment for spawned shells. System services (launchd/systemd) run with
 * no locale variables, which puts the shell in the C locale: its line editor
 * then renders UTF-8 continuation bytes 0x80–0x9F as C1 control characters
 * (e.g. `�<0091><0098>` for 员), garbling Chinese input in the terminal.
 * Default a UTF-8 locale so multibyte text round-trips.
 */
function shellEnv(): Record<string, string> {
	const env: Record<string, string> = {
		...process.env,
		TERM: "xterm-256color",
	};
	if (!env.LANG && !env.LC_ALL) env.LANG = "en_US.UTF-8";
	return env;
}

// ---------------------------------------------------------------------------
// node-pty ConoutConnection warning noise (Node --watch)
// ---------------------------------------------------------------------------
// node-pty's ConoutConnection warns about every unknown message from its ConPTY
// worker thread. Under `node --watch` (the dev server: `node --watch --import
// tsx`), Node's watch mode pushes `watch:require` / `watch:import` messages over
// the worker's message channel to track module dependencies; node-pty doesn't
// recognize them and logs one `Unexpected ConoutWorkerMessage { … }` per message
// — hundreds of lines per terminal (the SCM panel's hidden query PTY triggers it
// on every git-view open). The messages are harmless: the worker only ever sends
// its READY sentinel, which the handler does process. Filter that exact warning
// at the console boundary so dev output stays readable. Production runs without
// --watch and never produces these.
const originalWarn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
	if (args[0] === "Unexpected ConoutWorkerMessage") return;
	originalWarn(...args);
};

// ---------------------------------------------------------------------------
// spawn-helper permission repair (node-pty macOS prebuilds)
// ---------------------------------------------------------------------------
// node-pty 1.1.0 publishes its macOS prebuilds with `spawn-helper` lacking the
// execute bit (mode 0644 in the npm tarball), so posix_spawn fails with EACCES
// and node-pty throws the generic "posix_spawnp failed". Locally-built
// copies (build/Release) are fine; every `npm install` that picks the prebuild
// — e.g. `npm i -g pi-harness`, which is what system-service installs run — is
// broken until the bit is restored. Self-heal at startup AND lazily before
// every spawn (an `npm i -g` while the server is running replaces the helper
// under the running process, so the startup-only repair misses it).
// Best-effort: a read-only node_modules just keeps the old failure.

const require = createRequire(import.meta.url);

/** Absolute paths of every node-pty spawn-helper this install can exec. */
function spawnHelperPaths(): string[] {
	try {
		// require.resolve("node-pty") → <pkg>/lib/index.js → package root is two up.
		const pkgDir = dirname(dirname(require.resolve("node-pty")));
		const out: string[] = [];
		const built = join(pkgDir, "build", "Release", "spawn-helper");
		if (existsSync(built)) out.push(built);
		const prebuildsDir = join(pkgDir, "prebuilds");
		if (existsSync(prebuildsDir)) {
			for (const entry of readdirSync(prebuildsDir)) {
				const p = join(prebuildsDir, entry, "spawn-helper");
				if (existsSync(p)) out.push(p);
			}
		}
		return out;
	} catch {
		return [];
	}
}

/** Restore the +x bit on node-pty's spawn-helper binaries (idempotent). */
function repairSpawnHelperPermissions(): void {
	if (isWindows) return;
	for (const p of spawnHelperPaths()) {
		try {
			if ((statSync(p).mode & 0o111) === 0) chmodSync(p, 0o755);
		} catch {
			// best-effort; a read-only node_modules just keeps the old failure
		}
	}
}
repairSpawnHelperPermissions();

/** Path of a still-broken helper, for the error hint ("" when none). */
function brokenSpawnHelper(): string {
	if (isWindows) return "";
	for (const p of spawnHelperPaths()) {
		try {
			if ((statSync(p).mode & 0o111) === 0) return p;
		} catch {
			// ignore
		}
	}
	return "";
}

// ---------------------------------------------------------------------------
// macOS TCC camera/mic warning (launchd-spawned servers)
// ---------------------------------------------------------------------------
// TCC attributes camera/mic access to the process chain's "responsible
// process". When pi-harness runs as a launchd LaunchAgent (node ← launchd),
// the responsible process is node itself — a bare CLI binary with no app
// bundle / Info.plist / NSCameraUsageDescription — so TCC silently denies
// camera access (no prompt, nothing to tick in System Settings) and
// ffmpeg-style grabbers hang on frame capture. The identical command works
// from a terminal app that already holds the camera grant. Detect the
// "no GUI ancestor" case (ppid === 1 on macOS) and warn in the terminal.
const TCC_HINT = [
	"\x1b[33m[提示] 本终端由后台服务（launchd）启动，macOS 隐私权限（相机/麦克风/屏幕录制等）对此类进程不可用。\x1b[0m",
	"\x1b[90m  · 需要隐私权限的命令会被系统静默拒绝：不弹授权窗，系统设置里也无法勾选，表现多为卡死或无输出。",
	"  · 这类任务请在你自己已授权的前台终端里运行。",
	"  · 本终端内可运行不需要隐私权限的命令（如文件处理、网络请求、远程设备流）。",
	"  · 若改在前台终端里运行 pi-harness，本提示即不再出现。\x1b[0m",
].join("\r\n") + "\r\n";

/** True when this server was spawned by launchd (or orphaned) on macOS — no GUI app in the ancestry, so camera/mic TCC grants are unavailable. */
function launchdSpawnedOnMac(): boolean {
	return process.platform === "darwin" && process.ppid === 1;
}

// ---------------------------------------------------------------------------
// Key encoding (pure — byte-exact assertions live in terminal-smoke-test.mjs)
// ---------------------------------------------------------------------------
/** A key translated to the exact byte sequence for the PTY, or an error. */
export type TerminalKeyEncoding = { data: string } | { error: string };

/**
 * Translate a logical key (named key or single character) plus modifiers into
 * the exact byte sequence a PTY expects. Named keys are routed by NAME, so a
 * Ctrl/Alt combo is NEVER derived from the key's first letter: Ctrl+ArrowUp
 * must produce `ESC[1;5A`, not Ctrl+A, and Ctrl+Enter `ESC[13;5u`, not Ctrl+E.
 *  - arrows / F1–F4 / Home / End keep their plain form when unmodified and
 *    gain the xterm modifier parameter (`ESC[1;<m>X`) under Shift/Alt/Ctrl;
 *  - other named keys (Enter/Tab/Backspace/Escape/Insert/Delete/PageUp/PageDown)
 *    fall back to the CSI-u form (`ESC[<code>;<m>u`) once modified;
 *  - plain characters: Ctrl maps A–Z to 0x01–0x1A (error for non-letters),
 *    Shift uppercases, Alt prefixes with ESC.
 */
export function encodeTerminalKey(
	key: string,
	modifiers: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {},
): TerminalKeyEncoding {
	const named: Record<string, string> = {
		Enter: "\r", Return: "\r", Tab: "\t", Backspace: "\x7f", Escape: "\x1b",
		Up: "\x1b[A", ArrowUp: "\x1b[A", Down: "\x1b[B", ArrowDown: "\x1b[B",
		Left: "\x1b[D", ArrowLeft: "\x1b[D", Right: "\x1b[C", ArrowRight: "\x1b[C",
		Home: "\x1b[H", End: "\x1b[F", Delete: "\x1b[3~", Insert: "\x1b[2~",
		PageUp: "\x1b[5~", PageDown: "\x1b[6~", F1: "\x1bOP", F2: "\x1bOQ", F3: "\x1bOR", F4: "\x1bOS",
	};
	let data = named[key] ?? (key.length === 1 ? key : "");
	if (!data) return { error: `不支持的终端按键：${key}` };
	// xterm modifier encoding: 1=plain, 2=Shift, 3=Alt, 5=Ctrl,
	// 6=Ctrl+Shift, 7=Ctrl+Alt, 8=Ctrl+Alt+Shift.
	const modifier = 1 + (modifiers.shift ? 1 : 0) + (modifiers.alt ? 2 : 0) + (modifiers.ctrl ? 4 : 0);
	const arrow = /^\x1b\[([A-DHF])$/.exec(data);
	const functionKey = /^\x1bO([P-S])$/.exec(data);
	const namedCode: Record<string, number> = {
		Enter: 13, Return: 13, Tab: 9, Backspace: 127, Escape: 27,
		Insert: 2, Delete: 3, Home: 1, End: 4, PageUp: 5, PageDown: 6,
	};
	if (arrow && modifier !== 1) {
		data = `\x1b[1;${modifier}${arrow[1]}`;
	} else if (functionKey && modifier !== 1) {
		data = `\x1b[1;${modifier}${functionKey[1]}`;
	} else if (namedCode[key] !== undefined && modifier !== 1) {
		// CSI-u keeps named keys identifiable. In particular, Ctrl+Enter and
		// Ctrl+Tab must not be derived from the first letter of "Enter"/"Tab".
		data = `\x1b[${namedCode[key]};${modifier}u`;
	} else {
		if (modifiers.ctrl) {
			if (key.length !== 1) return { error: `Ctrl 组合键无效：${key}` };
			const code = key.toUpperCase().charCodeAt(0);
			if (code >= 64 && code <= 95) data = String.fromCharCode(code - 64);
			else return { error: `Ctrl 组合键无效：${key}` };
		} else if (modifiers.shift && key.length === 1) {
			data = key.toUpperCase();
		}
		if (modifiers.alt) data = "\x1b" + data;
	}
	return { data };
}

/**
 * Owns the PTYs of ONE project workspace (a TerminalRegistry slot, not a
 * conversation). All output is forwarded as `terminal_output` messages through
 * the provided emit (broadcast to every socket attached to the client session).
 * Failed spawns emit an error notice and terminal_exit instead of throwing into
 * the WebSocket dispatcher.
 */
export class TerminalManager {
	/** Live PTYs only. Exited entries move to history so they no longer consume
	 * the live-terminal limit while their output remains readable/replayable. */
	private terms = new Map<string, TermEntry>();
	private history = new Map<string, TermEntry>();
	private seq = 0;
	private tccHintShown = false;

	constructor(
		private emit: (msg: ServerMessage) => void,
		private readonly workspaceRoot: string,
		/** Service-wide live-PTY budget. `live` counts every workspace including
		 *  this one, so a new workspace cannot push the total past `max`; at the
		 *  cap we REFUSE the spawn instead of evicting someone else's shell. */
		private readonly quota?: { live: () => number; max: number },
	) {}

	/** Live PTYs (exited history entries do not count). */
	liveCount(): number {
		return this.terms.size;
	}

	/** Start a plain interactive shell in the given directory. */
	create(
		id: string,
		cwd: string,
		cols: number,
		rows: number,
		fallbackCwd: string,
		title?: string,
		opts?: { forceBash?: boolean },
	): TerminalInfo | null {
		const valid = this.validateId(id);
		if (valid) {
			this.fail(id, valid);
			return null;
		}
		if (this.terms.has(id)) return this.info(this.terms.get(id)!);
		// Every spawn path shares the same admission rule (ensureSpawnAllowed):
		// a NEW live PTY needs a free slot under the cap. Reusing an exited name
		// starts a fresh PTY and discards its old history — but only after the
		// slot check, so a rejected request keeps its retained output.
		if (!this.ensureSpawnAllowed(id)) return null;
		this.history.delete(id);
		const safeCwd = this.safeCwd(cwd || fallbackCwd);
		if (!safeCwd) {
			this.fail(id, "终端工作目录必须位于当前工作区内");
			return null;
		}
		if (
			this.spawnShell(
				id,
				safeCwd,
				cols,
				rows,
				title || `终端 ${++this.seq}`,
				undefined,
				opts?.forceBash,
			)
		) {
			this.maybeEmitTccHint(id);
			this.emitList();
			return this.info(this.terms.get(id)!);
		}
		return null;
	}

	/** Warn about unavailable camera/mic TCC grants in a fresh terminal, once per client. */
	private maybeEmitTccHint(id: string): void {
		if (this.tccHintShown || !launchdSpawnedOnMac()) return;
		this.tccHintShown = true;
		this.writeOut(id, TCC_HINT);
	}

	/**
	 * Start a shell in the command's directory and run the command in it.
	 *
	 * If a terminal with this id already exists it is RESTARTED in place: the
	 * running process is killed and a fresh shell runs the command again in the
	 * same terminal (used when re-running a command by clicking its entry).
	 */
	runCommand(
		id: string,
		def: CommandDef,
		cols: number,
		rows: number,
		pwd: string,
	): void {
		const invalidId = this.validateId(id);
		if (invalidId) {
			this.fail(id, invalidId);
			return;
		}
		const existing = this.terms.get(id);
		// Same admission rule as create(): a live terminal may be restarted in
		// place, but a NEW live PTY needs a free slot — an id sitting in history
		// (exited) does NOT grant one, or re-running exited terminals while at
		// the cap could push the live count past MAX_TERMINALS.
		if (!existing && !this.ensureSpawnAllowed(id)) return;
		const rawDir = resolveCommandCwd(def.cwd, pwd);
		const dir = this.safeCwd(rawDir);
		const command = expandPwd(def.command.trim(), pwd);
		const title = def.name || command || `终端 ${++this.seq}`;
		if (!dir) {
			this.fail(id, "终端工作目录必须位于当前工作区内");
			return;
		}

		if (existing) {
			// Re-run in place: interrupt the current process (kill the PTY's
			// process group) and start a fresh shell with the same id. Keep the
			// last known size so the replacement matches the xterm's dimensions.
			if (!existing.exited) {
				this.flushPending(existing);
				this.closeInput(existing);
				try {
					existing.pty.kill();
				} catch {
					// already dead
				}
			}
			cols = existing.cols || cols;
			rows = existing.rows || rows;
			this.terms.delete(id);
		}
		this.history.delete(id);

		const ok = this.spawnShell(id, dir, cols, rows, title, def);
		if (!ok) return;
		this.emitList();
		// The local banner must not signal that the new shell is ready.
		const banner =
			"\x1b[2J\x1b[3J\x1b[H" +
			`\x1b[90m> ${command}\x1b[0m  \x1b[90m(${dir})\x1b[0m\r\n`;
		const fresh = this.terms.get(id);
		if (fresh) this.appendOutput(fresh, banner);
		this.writeOut(id, banner);
		this.maybeEmitTccHint(id);
		if (command) this.input(id, command + "\r");
	}

	/** Spawn the user's shell as a PTY. Returns false when the spawn failed. */
	private spawnShell(
		id: string,
		cwd: string,
		cols: number,
		rows: number,
		title: string,
		command?: CommandDef,
		forceBash?: boolean,
	): boolean {
		let abs = cwd;
		if (!abs) abs = homedir();
		else if (!isAbsolute(abs)) abs = resolve(abs);
		try {
			if (!existsSync(abs) || !statSync(abs).isDirectory()) {
				this.fail(id, `目录不存在或不是目录：${abs}`);
				return false;
			}
		} catch {
			this.fail(id, `无法访问终端目录：${abs}`);
			return false;
		}
		// node-pty's spawn-helper may have lost its +x bit since the last repair
		// (e.g. a global npm install replaced the helper while this server runs).
		repairSpawnHelperPermissions();
		let pty: IPty;
		let waitForBash: boolean;
		try {
			const { shell, args } = forceBash ? resolveBashShell() : resolveShell();
			waitForBash = isWindows && args.includes("-i");
			pty = spawn(shell, args, {
				name: "xterm-256color",
				cols: Math.max(2, Math.floor(cols) || 80),
				rows: Math.max(2, Math.floor(rows) || 24),
				cwd: abs,
				env: shellEnv(),
			});
		} catch (err) {
			const helper = brokenSpawnHelper();
			this.fail(
				id,
				helper
					? `启动终端失败：${(err as Error).message}（node-pty 的 spawn-helper 缺少执行权限，请运行：chmod +x "${helper}"）`
					: `启动终端失败：${(err as Error).message}`,
			);
			return false;
		}
		const entry: TermEntry = {
			id,
			pty,
			title,
			cwd: abs,
			cols: Math.max(2, Math.floor(cols) || 80),
			rows: Math.max(2, Math.floor(rows) || 24),
			exited: false,
			exitCode: null,
			command,
			output: "",
			outputOffset: 0,
			waiters: new Set(),
			pendingOut: "",
			flushTimer: null,
		};
		this.terms.set(id, entry);
		if (waitForBash) {
			// A custom prompt can be silent. Bound the wait without resending
			// anything that may already have reached the shell.
			const timer = setTimeout(() => this.releaseInput(entry), 2500).unref();
			entry.startup = { input: "", prefix: "", timer };
		}
		// The closures capture `entry`: after a restart the map points at the
		// replacement, so a late event from the OLD pty must be ignored.
		pty.onData((data) => {
			if (this.terms.get(id) !== entry) return;
			this.appendOutput(entry, data);
			if (entry.startup) {
				entry.startup.prefix += data;
				if (entry.startup.prefix.length >= 4096 || bashStarted(entry.startup.prefix)) this.releaseInput(entry);
			}
			// Coalesce instead of emitting per chunk: node-pty onData fires per
			// ConPTY read buffer (dozens of bytes to a few KB each), so a build or
			// `cat` of a big file used to produce hundreds/thousands of WS frames
			// per second — each paying stringify + frame + parse + dispatch cost.
			// A one-frame micro-batch cuts the frame rate 10-50× at ≤16ms latency
			// (imperceptible; xterm writes batch data more efficiently anyway).
			this.queueOut(entry, data);
		});
		pty.onExit(({ exitCode }) => {
			if (this.terms.get(id) !== entry) return;
			this.exit(id, exitCode);
		});
		return true;
	}

	/** Emit output immediately, bypassing the coalescing window (rare paths:
	 *  one-shot hints/banners — not per-chunk data). */
	private writeOut(id: string, data: string): void {
		this.emit({ type: "terminal_output", terminalId: id, data });
	}

	/** Queue output for the coalescing window; flushes via flushPending. */
	private queueOut(entry: TermEntry, data: string): void {
		entry.pendingOut += data;
		if (entry.flushTimer) return;
		entry.flushTimer = setTimeout(() => {
			entry.flushTimer = null;
			this.flushPending(entry);
		}, OUTPUT_FLUSH_MS);
	}

	/** Emit everything queued for this terminal (no-op when nothing pending). */
	private flushPending(entry: TermEntry): void {
		if (entry.flushTimer) {
			clearTimeout(entry.flushTimer);
			entry.flushTimer = null;
		}
		if (!entry.pendingOut) return;
		const pending = entry.pendingOut;
		entry.pendingOut = "";
		this.emit({ type: "terminal_output", terminalId: entry.id, data: pending });
	}

	private appendOutput(entry: TermEntry, data: string): void {
		entry.output += data;
		if (entry.output.length > MAX_OUTPUT) {
			const drop = entry.output.length - MAX_OUTPUT;
			entry.output = entry.output.slice(drop);
			entry.outputOffset += drop;
		}
		for (const wake of entry.waiters) wake();
		entry.waiters.clear();
	}

	private validateId(id: string): string | null {
		if (!id || id.length > MAX_ID || !/^[A-Za-z0-9._:-]+$/.test(id)) {
			return "终端名称无效：只能使用字母、数字、.-、_ 或 :（最长 80 字符）";
		}
		return null;
	}

	/**
	 * Admission control for EVERY spawn path (create / runCommand): spawning a
	 * NEW live PTY is only allowed while the live count is below MAX_TERMINALS.
	 * Restarting an id that is ALREADY live is always allowed (no extra slot).
	 * History entries (exited terminals) do not reserve a slot — re-spawning
	 * one while at the cap is rejected with the standard error feedback.
	 */
	private ensureSpawnAllowed(id: string): boolean {
		if (this.terms.has(id)) return true;
		if (this.terms.size >= MAX_TERMINALS) {
			this.fail(id, `终端数量已达上限（${MAX_TERMINALS}）`);
			return false;
		}
		// Service-wide cap on top of the per-workspace one: terminals now outlive
		// conversations, so "16 per project" alone would grow with every project
		// the user ever opened. Refuse the NEW PTY; never evict a live one.
		if (this.quota && this.quota.live() >= this.quota.max) {
			this.fail(id, `终端总数已达上限（${this.quota.max}），请先关闭一些终端`);
			return false;
		}
		return true;
	}

	private safeCwd(raw: string): string | null {
		try {
			// Match projectRootKey's native paths, including Windows 8.3 aliases.
			const root = realpathSync.native(resolve(this.workspaceRoot));
			const candidate = realpathSync.native(isAbsolute(raw) ? resolve(raw) : resolve(root, raw));
			const rel = relative(root, candidate);
			if (rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) {
				return candidate;
			}
		} catch {
			// Missing directories and broken symlinks are rejected by the boundary.
		}
		return null;
	}

	private info(entry: TermEntry): TerminalInfo {
		return {
			id: entry.id,
			title: entry.title,
			cwd: entry.cwd,
			cols: entry.cols,
			rows: entry.rows,
			running: !entry.exited,
			exitCode: entry.exitCode,
			command: entry.command,
		};
	}

	has(id: string): boolean {
		return this.terms.has(id) || this.history.has(id);
	}

	private find(id: string): TermEntry | undefined {
		return this.terms.get(id) ?? this.history.get(id);
	}

	list(): TerminalInfo[] {
		return [...this.terms.values(), ...this.history.values()].map((entry) => this.info(entry));
	}

	private emitList(): void {
		this.emit({ type: "terminal_list", terminals: this.list() });
	}

	/** Retained output window, replayed when the user returns to this workspace. */
	replay(): { terminalId: string; data: string }[] {
		return [...this.terms.values(), ...this.history.values()]
			.filter((entry) => entry.output.length > 0)
			.map((entry) => ({ terminalId: entry.id, data: entry.output }));
	}

	private closeInput(entry: TermEntry): void {
		entry.exited = true;
		if (entry.startup) clearTimeout(entry.startup.timer);
		entry.startup = undefined;
	}

	private releaseInput(entry: TermEntry): void {
		const startup = entry.startup;
		if (!startup) return;
		clearTimeout(startup.timer);
		entry.startup = undefined;
		if (!startup.input || entry.exited || this.terms.get(entry.id) !== entry) return;
		try { entry.pty.write(startup.input); }
		catch { this.emit({ type: "notice", level: "error", text: "终端输入写入失败" }); }
	}

	/**
	 * Input from the browser. Oversized payloads are dropped with a notice rather
	 * than written into the PTY (a truncated shell command is worse than none).
	 */
	input(id: string, data: string): void {
		const entry = this.terms.get(id);
		if (!entry || entry.exited) return;
		if ((entry.startup?.input.length ?? 0) + data.length > MAX_INPUT) {
			this.emit({ type: "notice", level: "error", text: `输入过长（上限 ${MAX_INPUT} 字符）` });
			return;
		}
		if (entry.startup) entry.startup.input += data;
		else entry.pty.write(data);
	}

	/** Emit a terminal failure (bad cwd, spawn error) and mark the terminal dead. */
	private fail(id: string, text: string): void {
		this.emit({ type: "notice", level: "error", text });
		this.emit({
			type: "terminal_output",
			terminalId: id,
			data: `\x1b[91m${text}\x1b[0m\r\n`,
		});
		this.emit({ type: "terminal_exit", terminalId: id, exitCode: null });
	}

	private exit(id: string, exitCode: number): void {
		const entry = this.terms.get(id);
		if (!entry || entry.exited) return;

		// Flush queued output BEFORE the exit banner so ordering is preserved.
		this.flushPending(entry);
		const banner = `\r\n\x1b[90m[进程已退出，退出码 ${exitCode}]\x1b[0m\r\n`;
		this.appendOutput(entry, banner);
		this.emit({ type: "terminal_output", terminalId: id, data: banner });
		this.closeInput(entry);
		entry.exitCode = exitCode;
		this.terms.delete(id);
		while (this.history.size >= MAX_TERMINAL_HISTORY) {
			const oldest = this.history.keys().next().value;
			if (typeof oldest !== "string") break;
			this.history.delete(oldest);
		}
		this.history.set(id, entry);
		this.emit({ type: "terminal_exit", terminalId: id, exitCode });
		this.emitList();
	}

	resize(id: string, cols: number, rows: number): void {
		const entry = this.terms.get(id);
		if (!entry || entry.exited) return;
		try {
			entry.pty.resize(
				Math.max(2, Math.floor(cols) || 80),
				Math.max(2, Math.floor(rows) || 24),
			);
			// Remember the size so an in-place restart spawns at the same dims.
			entry.cols = Math.max(2, Math.floor(cols) || 80);
			entry.rows = Math.max(2, Math.floor(rows) || 24);
		} catch {
			// PTY already gone — nothing to do.
		}
	}

	/** Kill one terminal (tab closed), including an exited terminal's retained history. */
	kill(id: string): void {
		const entry = this.terms.get(id);
		if (entry) {

			this.flushPending(entry);
			this.closeInput(entry);
			try {
				entry.pty.kill();
			} catch {
				// already dead
			}
			this.terms.delete(id);
			this.emit({ type: "terminal_exit", terminalId: id, exitCode: null });
			this.emitList();
			return;
		}
		if (this.history.delete(id)) this.emitList();
	}

	/**
	 * Rename a tab (live or exited). Terminal names are user-facing labels only:
	 * the PTY, its cwd and any associated command are untouched. Control
	 * characters are stripped and the name is capped so a pasted blob cannot
	 * break the tab strip.
	 */
	rename(id: string, title: string): boolean {
		const entry = this.find(id);
		if (!entry) return false;
		const next = title
			// eslint-disable-next-line no-control-regex
			.replace(/[\u0000-\u001f\u007f]/g, " ")
			.trim()
			.slice(0, 80);
		if (!next || next === entry.title) return Boolean(next);
		entry.title = next;
		this.emitList();
		return true;
	}

	/** Kill every terminal of this workspace (service shutdown / workspace disposal). */
	killAll(): void {
		for (const entry of this.terms.values()) {

			if (entry.exited) continue;
			this.closeInput(entry);
			try {
				entry.pty.kill();
			} catch {
				// already dead
			}
		}
		for (const entry of this.terms.values()) {
			for (const wake of entry.waiters) wake();
			entry.waiters.clear();

		}
		this.terms.clear();
		this.history.clear();
		this.emitList();
	}
}
