import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { PiAgent } from "../../protocol.js";
import { piPath, readSession, validSessionId } from "../session-file.js";

export const agentEntry = "harness:subagent";
const terminal = new Set(["completed", "failed", "aborted", "interrupted"]);
export function agentIndex(value: unknown): PiAgent | undefined {
	if (!value || typeof value !== "object") return;
	const { id, title, name, status, task, parentToolCallId, durationMs, error } = value as PiAgent;
	if (!validSessionId(id) || typeof name !== "string" || typeof task !== "string" || typeof parentToolCallId !== "string"
		|| (!terminal.has(status) && status !== "running")) return;
	return { id, title: typeof title === "string" ? title.slice(0, 100) : undefined, name: name.slice(0, 128), status, task: task.slice(0, 600), parentToolCallId: parentToolCallId.slice(0, 512),
		durationMs: Number.isSafeInteger(durationMs) ? durationMs : undefined,
		...(typeof error === "string" && error.trim() ? { error: error.slice(0, 400) } : {}) };
}

/** A running entry from a previous process can never imply a live job. */
export function savedAgents(branch: readonly SessionEntry[]) {
	const agents = new Map<string, PiAgent>();
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== agentEntry) continue;
		const agent = agentIndex(entry.data);
		if (agent) agents.set(agent.id, agent.status === "running" ? { ...agent, status: "interrupted" } : agent);
	}
	return [...agents.values()].reverse();
}

function agentDirectory(dataDir: string, parent: string, create: boolean) {
	if (!validSessionId(parent)) throw Error("Invalid subagent identity");
	const base = piPath(join(dataDir, "pi"), dataDir);
	const dir = piPath(join(base, "subagents", parent), dataDir);
	if (create) {
		mkdirSync(base, { recursive: true, mode: 0o700 });
		for (const path of [join(base, "subagents"), dir]) {
			try { mkdirSync(path, { mode: 0o700 }); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
			if (realpathSync.native(path) !== join(realpathSync.native(base), path === dir ? join("subagents", parent) : "subagents")) throw Error("Unsafe subagent directory");
		}
	}
	if (realpathSync.native(dir) !== join(realpathSync.native(base), "subagents", parent)) throw Error("Invalid subagent path");
	return dir;
}

function childFile(dataDir: string, parent: string, id: string, create: boolean) {
	if (!validSessionId(parent) || !validSessionId(id)) throw Error("Invalid subagent identity");
	const dir = agentDirectory(dataDir, parent, create);
	return { dir, file: join(dir, id + ".jsonl") };
}

/**
 * Where a parent session's isolated subagent worktrees live. The result is a
 * real path, so it can be compared with what git prints. Without `create` a
 * session that never used isolation has no such directory and this throws ENOENT.
 */
export function worktreeArea(dataDir: string, parent: string, create: boolean) {
	const dir = agentDirectory(dataDir, parent, create);
	const area = join(dir, "worktrees");
	if (create) {
		try { mkdirSync(area, { mode: 0o700 }); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
	}
	const real = realpathSync.native(area);
	if (real !== join(realpathSync.native(dir), "worktrees")) throw Error("Unsafe worktree directory");
	return real;
}

export function childSession(dataDir: string, parent: string, id: string, cwd: string) {
	const { dir, file } = childFile(dataDir, parent, id, true);
	const manager = SessionManager.create(cwd, dir, { id });
	// Seed the explicit path with the public header. Opening an absent file
	// directly would generate a different ID.
	writeFileSync(file, JSON.stringify(manager.getHeader()) + "\n", { mode: 0o600, flag: "wx" });
	manager.setSessionFile(file);
	return manager;
}

export function childHistory(dataDir: string, parent: string, id: string, cwd: string) {
	const { dir, file } = childFile(dataDir, parent, id, false);
	return readSession(file, cwd, id, dir);
}
