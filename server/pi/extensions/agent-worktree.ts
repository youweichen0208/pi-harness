import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { EditOperations, WriteOperations } from "@earendil-works/pi-coding-agent";
import { validSessionId } from "../session-file.js";

/**
 * Optional isolation for parallel subagents that can change files: each gets a
 * temporary detached git worktree of the parent repository. A child that
 * changed nothing leaves nothing behind. Otherwise its work is committed to a
 * branch and the worktree is kept for the parent to merge, never removed here.
 *
 * Every git call is hardened against what a repository can make git run
 * (hooks, fsmonitor, signing) and against the environment redirecting git to
 * another repository. This is not a sandbox: the child's bash is unrestricted.
 */

export type Repo = { root: string; prefix: string; base: string; dirty?: boolean };
export type Tree = { id: string; name: string; path: string; cwd: string; area: string; repo: Repo };
export type Outcome =
	| { changed: false; note?: string }
	| { changed: true; path: string; base: string; branch?: string; files: string[]; fileCount?: number; insertions?: number; deletions?: number; note?: string };
export type Recovered = { id: string; name: string; path: string; outcome: Outcome };
type Meta = { id: string; name: string; repo: string; base: string; pid: number };

const execute = promisify(execFile);
const limits = { quick: 30_000, heavy: 120_000, status: 5_000, buffer: 16 * 1024 * 1024, files: 30, name: 160 };
const sha = /^[0-9a-f]{40,64}$/;
const location = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_QUARANTINE_PATH"];
const quiet = ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
// The hooks directory is a path that is never created, so no hook can run.
const hardened = (area: string) => [...quiet, "-c", "core.hooksPath=" + join(area, ".no-hooks"), "-c", "core.longpaths=true", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
const signed = ["-c", "user.name=Pi Subagent", "-c", "user.email=subagent@pi-harness.invalid"];

type Options = { signal?: AbortSignal; timeout?: number; ceiling?: string; config?: readonly string[] };
type Result = { code: number; out: string; err: string };

function message(error: unknown) {
	return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/** A non-zero exit is a result. Spawn failures, timeouts and aborts throw. */
async function run(cwd: string, args: readonly string[], options: Options = {}): Promise<Result> {
	const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
	for (const key of location) delete env[key];
	// Never let git walk above the worktree into whatever repository encloses the data directory.
	if (options.ceiling) env.GIT_CEILING_DIRECTORIES = options.ceiling;
	try {
		const { stdout, stderr } = await execute("git", [...(options.config ?? quiet), ...args], {
			cwd, env, encoding: "utf8", timeout: options.timeout ?? limits.quick, maxBuffer: limits.buffer, signal: options.signal, windowsHide: true,
		});
		return { code: 0, out: stdout, err: stderr };
	} catch (error) {
		const failure = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean };
		if (typeof failure.code === "number") return { code: failure.code, out: failure.stdout ?? "", err: failure.stderr ?? "" };
		throw Error(`git ${args[0]} ${failure.killed ? "timed out" : "failed: " + failure.message}`);
	}
}

async function git(cwd: string, args: readonly string[], options?: Options) {
	const result = await run(cwd, args, options);
	if (result.code !== 0) throw Error(`git ${args[0]} failed: ${(result.err || result.out).trim().split("\n")[0].slice(0, 200)}`);
	return result.out;
}

const label = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 128) || "subagent";
const exists = async (path: string) => (await lstat(path).catch(() => undefined)) !== undefined;
const sameFile = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const recordPath = (area: string, id: string) => join(area, id + ".json");
const forget = (tree: Tree) => rm(recordPath(tree.area, tree.id), { force: true }).catch(() => {});

// Serialize git metadata mutations (worktree add/remove/prune, branch creation) per repository
// so parallel subagents never contend on shared .git/worktrees or ref locks.
const repoLocks = new Map<string, Promise<void>>();
async function withRepoLock<T>(repoRoot: string, work: () => Promise<T>): Promise<T> {
	const key = process.platform === "win32" ? resolve(repoRoot).toLowerCase() : resolve(repoRoot);
	const prev = repoLocks.get(key) ?? Promise.resolve();
	let release!: () => void;
	const next = new Promise<void>(done => { release = done; });
	const tail = prev.then(() => next, () => next);
	repoLocks.set(key, tail);
	await prev;
	try { return await work(); }
	finally {
		release();
		if (repoLocks.get(key) === tail) repoLocks.delete(key);
	}
}

/** Checks the parent can have a worktree: a repository with at least one commit. */
export async function inspect(cwd: string, signal?: AbortSignal): Promise<Repo> {
	const top = await run(cwd, ["rev-parse", "--show-toplevel", "--show-prefix"], { signal });
	const [rawTop = "", rawPrefix = ""] = top.out.replace(/\r\n/g, "\n").split("\n");
	const toplevel = rawTop.replace(/\r$/, ""), prefix = rawPrefix.replace(/\r$/, "");
	if (top.code !== 0 || !isAbsolute(toplevel)) {
		const detail = top.err.trim().split("\n")[0].slice(0, 200);
		throw Error("Worktree isolation needs a git repository, and the working directory is not inside one" + (detail ? ` (${detail})` : ""));
	}
	const root = resolve(toplevel);
	const head = await run(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { signal });
	const base = head.out.trim();
	if (head.code !== 0 || !sha.test(base)) throw Error("Worktree isolation needs a commit to start from, and this repository has no commits yet");
	// Only used to warn that the child cannot see uncommitted changes, so it may be skipped.
	const status = await run(root, ["status", "--porcelain", "-z", "--untracked-files=normal"], { signal, timeout: limits.status }).catch(() => undefined);
	return { root, prefix, base, dirty: status?.code === 0 ? status.out.length > 0 : undefined };
}

async function record(tree: Tree) {
	const file = recordPath(tree.area, tree.id);
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, JSON.stringify({ v: 1, id: tree.id, name: tree.name, repo: tree.repo.root, base: tree.repo.base, pid: process.pid, created: Date.now() }), { mode: 0o600, flag: "wx" });
	await rename(temporary, file);
}

/** Records the worktree first, so a crash at any later point leaves something the sweep can find. */
export async function create(repo: Repo, area: string, id: string, name: string, signal?: AbortSignal): Promise<Tree> {
	if (!validSessionId(id)) throw Error("Invalid subagent identity");
	const path = join(area, id);
	const tree: Tree = { id, name: label(name), path, cwd: path, area, repo };
	await record(tree);
	try {
		await withRepoLock(repo.root, async () => {
			if (signal?.aborted) throw Error("git worktree aborted");
			await git(repo.root, ["worktree", "add", "--detach", "--quiet", path, repo.base], { config: hardened(area), timeout: limits.heavy, signal });
		});
		// Keep the child where the parent works, when that directory exists at the base commit.
		const nested = resolve(path, repo.prefix);
		if (nested !== path && (await lstat(nested).catch(() => undefined))?.isDirectory()) tree.cwd = nested;
		return tree;
	} catch (error) {
		await discard(tree);
		throw error;
	}
}

/** Removes only a directory this module made: directly inside the area, named by a valid id, and not a link. */
async function erase({ path, area, id }: Tree) {
	const info = await lstat(path);
	if (!info.isDirectory() || !validSessionId(id) || resolve(path) !== join(area, id)) return;
	await rm(path, { recursive: true, force: true, maxRetries: 3 });
}

async function remove(tree: Tree) {
	return withRepoLock(tree.repo.root, async () => {
		const config = hardened(tree.area);
		if (await exists(tree.path)) {
			const removed = await run(tree.repo.root, ["worktree", "remove", "--force", tree.path], { config, timeout: limits.heavy }).catch(() => undefined);
			if (removed?.code !== 0 && await exists(tree.path)) await erase(tree).catch(() => {});
		}
		await run(tree.repo.root, ["worktree", "prune"], { config }).catch(() => {});
		return !(await exists(tree.path));
	});
}

/** For a worktree that never started. Best effort; what stays is retried by the sweep. */
export async function discard(tree: Tree): Promise<void> {
	try { if (await remove(tree)) await forget(tree); }
	catch { /* best effort */ }
}

/** A worktree is only ours to run git in while its own `.git` file makes it the top level. */
async function verified({ path, area }: Tree) {
	const marker = await lstat(join(path, ".git")).catch(() => undefined);
	if (!marker?.isFile()) return false;
	const top = await run(path, ["rev-parse", "--show-toplevel"], { ceiling: area });
	if (top.code !== 0) return false;
	const [topReal, pathReal] = await Promise.all([
		realpath(resolve(top.out.trim())).catch(() => undefined),
		realpath(path).catch(() => undefined),
	]);
	return !!topReal && !!pathReal && sameFile(topReal, pathReal);
}

function summarize(output: string) {
	const files: string[] = [];
	let fileCount = 0, insertions = 0, deletions = 0;
	for (const entry of output.split("\0")) {
		if (!entry) continue;
		const [added, removed, ...rest] = entry.split("\t");
		fileCount++;
		// A binary file counts as a changed file without lines.
		insertions += Number(added) || 0;
		deletions += Number(removed) || 0;
		if (files.length < limits.files) files.push(rest.join("\t").slice(0, limits.name));
	}
	return { files, fileCount, insertions, deletions };
}

async function conclude(tree: Tree): Promise<Outcome> {
	const { path, area, repo } = tree;
	const base = repo.base.slice(0, 12);
	const info = await lstat(path).catch(() => undefined);
	if (!info) {
		await withRepoLock(repo.root, () => run(repo.root, ["worktree", "prune"], { config: hardened(area) }).catch(() => {}));
		await forget(tree);
		return { changed: false, note: "The worktree is gone" };
	}
	if (!info.isDirectory() || !await verified(tree)) {
		await forget(tree);
		return { changed: true, path, base, files: [], note: "Not a git worktree any more; left in place" };
	}
	const options = { config: hardened(area), ceiling: area, timeout: limits.heavy };
	await git(path, ["add", "-A"], options);
	const staged = await run(path, ["diff", "--cached", "--quiet"], options);
	if (staged.code > 1) throw Error("git diff failed: " + staged.err.trim().split("\n")[0].slice(0, 200));
	if (staged.code === 1) {
		await git(path, ["commit", "--quiet", "--no-verify", "--no-gpg-sign", "-m", "pi-harness subagent snapshot", "-m", "Task: " + tree.name], { ...options, config: [...options.config, ...signed] });
	}
	if ((await git(path, ["rev-parse", "HEAD"], options)).trim() === repo.base) {
		if (!await remove(tree)) return { changed: false, note: "Could not remove the unchanged worktree; it stays in " + path };
		await forget(tree);
		return { changed: false };
	}
	const notes: string[] = [];
	let branch = (await run(path, ["symbolic-ref", "--quiet", "--short", "HEAD"], options)).out.trim() || undefined;
	if (!branch) {
		const clean = tree.id.replace(/[^A-Za-z0-9-]/g, "") || "agent";
		branch = await withRepoLock(repo.root, async () => {
			for (const candidate of new Set(["pi-subagent/" + clean.slice(0, 8), "pi-subagent/" + clean])) {
				if ((await run(path, ["checkout", "--quiet", "-b", candidate], options)).code === 0) return candidate;
			}
			return undefined;
		});
		if (!branch) notes.push("No branch could be created, so the commits are on a detached HEAD of the worktree");
	}
	const diff = await run(path, ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", repo.base, "HEAD"], options).catch(() => undefined);
	const stats = diff?.code === 0 ? summarize(diff.out) : { files: [] };
	if ("fileCount" in stats && stats.fileCount === 0) notes.push("No net file changes against the base commit");
	await forget(tree);
	return { changed: true, path, base, ...(branch ? { branch } : {}), ...stats, ...(notes.length ? { note: notes.join("; ") } : {}) };
}

/**
 * Ends a child's worktree. Never throws, and is safe to repeat: whatever it
 * cannot decide, it keeps, and the record stays so the sweep can try again.
 */
export async function finish(tree: Tree): Promise<Outcome> {
	try { return await conclude(tree); }
	catch (error) { return { changed: true, path: tree.path, base: tree.repo.base.slice(0, 12), files: [], note: "Kept the worktree; finishing it failed: " + message(error) }; }
}

async function load(area: string, file: string): Promise<Meta | undefined> {
	try {
		const path = join(area, file);
		const info = await lstat(path);
		if (!info.isFile() || info.size > 4096) return;
		const { v, id, name, repo, base, pid } = JSON.parse(await readFile(path, "utf8")) as Partial<Meta> & { v?: number };
		if (v !== 1 || typeof id !== "string" || id + ".json" !== file || !validSessionId(id) || typeof name !== "string"
			|| typeof repo !== "string" || !isAbsolute(repo) || typeof base !== "string" || !sha.test(base) || !Number.isSafeInteger(pid) || pid! <= 0) return;
		return { id, name: label(name), repo, base, pid: pid! };
	} catch { /* unreadable records are never acted on */ }
}

function alive(pid: number) {
	try { process.kill(pid, 0); return true; }
	catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/**
 * Finishes the worktrees a crashed process left behind. A record is left alone
 * when it is invalid, when `live` names it, or when another process that is
 * still running owns it. Its own process's unlisted records are orphans too:
 * they are retries of a removal that failed earlier.
 */
export async function sweep(area: string, live: ReadonlySet<string>): Promise<Recovered[]> {
	const recovered: Recovered[] = [];
	for (const file of (await readdir(area).catch(() => [] as string[])).filter(name => name.endsWith(".json")).sort()) {
		const meta = await load(area, file);
		if (!meta || live.has(meta.id) || (meta.pid !== process.pid && alive(meta.pid))) continue;
		const path = join(area, meta.id);
		const tree: Tree = { id: meta.id, name: meta.name, path, cwd: path, area, repo: { root: meta.repo, prefix: "", base: meta.base } };
		recovered.push({ id: meta.id, name: meta.name, path, outcome: await finish(tree) });
	}
	return recovered;
}

const outside = (value: string, tree: Tree) => Error(`${value} is outside this isolated worktree (${tree.path}). Use a path relative to the working directory.`);
const within = (root: string, path: string) => {
	const rel = relative(root, path);
	return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};

/**
 * File operations for the write and edit tools that refuse paths outside the
 * worktree, links included. This stops accidental writes through absolute
 * paths into the parent's checkout. It is not a sandbox: bash is unrestricted.
 */
export function confine(tree: Tree): { write: WriteOperations; edit: EditOperations } {
	const guard = async (value: string) => {
		const root = await realpath(tree.path).catch(() => { throw outside(value, tree); });
		const target = resolve(value);
		// The deepest entry that exists decides, as it is where any link would be followed.
		for (let current = target; ; current = dirname(current)) {
			const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
				throw outside(value, tree);
			});
			if (!info) {
				if (dirname(current) === current) throw outside(value, tree);
				continue;
			}
			const real = await realpath(current).catch(() => { throw outside(value, tree); });
			if (!within(root, real)) throw outside(value, tree);
			return target;
		}
	};
	const save = async (path: string, content: string) => { await writeFile(await guard(path), content, "utf-8"); };
	return {
		write: {
			writeFile: save,
			mkdir: async dir => { await mkdir(await guard(dir), { recursive: true }); },
		},
		edit: {
			writeFile: save,
			readFile: async path => readFile(await guard(path)),
			access: async path => { await access(await guard(path), constants.R_OK | constants.W_OK); },
		},
	};
}
