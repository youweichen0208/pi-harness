import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { testEnv } from "../../../tests/lib/test-env.mjs";

const GIT_LOCATION_KEYS = [
	"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX",
	"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE",
	"GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_QUARANTINE_PATH",
];

function cleanGitEnv() {
	const env = testEnv({ GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" });
	for (const key of GIT_LOCATION_KEYS) delete env[key];
	return env;
}

export function runGit(cwd, args, env = {}, input) {
	return execFileSync("git", [
		"-c", "user.name=Bench",
		"-c", "user.email=bench@pi-harness.invalid",
		"-c", "commit.gpgsign=false",
		"-c", "core.fsmonitor=false",
		"-c", "core.hooksPath=" + devNull,
		"-c", "gc.auto=0",
		...args,
	], { cwd, input, env: { ...cleanGitEnv(), ...env }, encoding: "utf8", timeout: 30000, maxBuffer: 128 * 1024 * 1024 });
}

export function prepareTaskWorkspace(sourceRepoDir, targetDir, prepare) {
	mkdirSync(targetDir, { recursive: true });
	const removed = [];
	if (readdirSync(targetDir).length) throw Error("Expected an empty workspace");
	cpSync(sourceRepoDir, targetDir, {
		recursive: true, verbatimSymlinks: true,
		filter(path) {
			const name = relative(sourceRepoDir, path).replaceAll("\\", "/");
			if (!name) return true;
			if (!/(^|\/)(\.git|\.pi|\.agents|\.claude|\.cursor|agents(?:\.override)?\.md|claude\.md|\.mcp\.json|\.github\/copilot-instructions\.md)$/i.test(name)) return true;
			removed.push(name);
			if (lstatSync(path).isDirectory() && !name.endsWith(".git")) {
				for (const entry of readdirSync(path, { recursive: true })) removed.push(name + "/" + entry);
			}
			return false;
		},
	});
	prepare?.(targetDir);
	runGit(targetDir, ["init", "-q"]);
	runGit(targetDir, ["config", "user.name", "Bench"]);
	runGit(targetDir, ["config", "user.email", "bench@pi-harness.invalid"]);
	runGit(targetDir, ["add", "-f", "-A"]);
	const date = "2026-01-01T00:00:00Z";
	runGit(targetDir, ["commit", "-q", "-m", "initial baseline"], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
	const baseHead = runGit(targetDir, ["rev-parse", "HEAD"]).trim();
	return { cwd: targetDir, baseHead, removed: removed.sort() };
}

// Take this copy before the agent starts. Its config, hooks, index and object store
// never come from the (subsequently writable) project mount.
export function freezeBaseline(repo, trusted) {
	cpSync(join(repo, ".git"), join(trusted, ".git"), { recursive: true });
}

export function restorePatch(trusted, baseHead, patch, dest) {
	mkdirSync(dest, { recursive: true });
	if (readdirSync(dest).length) throw Error("Refusing to overwrite a nonempty checkout");
	const dir = mkdtempSync(join(tmpdir(), "bench-restore-"));
	const env = { GIT_DIR: resolve(trusted, ".git"), GIT_INDEX_FILE: join(dir, "index"), GIT_WORK_TREE: resolve(dest) };
	try {
		runGit(dest, ["read-tree", baseHead], env);
		if (patch?.length) runGit(dest, ["apply", "--cached", "--binary", "--whitespace=nowarn", "-"], env, patch);
		runGit(dest, ["checkout-index", "-a", "-f"], env);
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

/** A disposable index includes new files without staging anything in the agent checkout. */
export function capturePatch(repoDir, baseHead, workTree = repoDir) {
	const dir = mkdtempSync(join(tmpdir(), "bench-index-"));
	const env = { GIT_DIR: resolve(repoDir, ".git"), GIT_INDEX_FILE: join(dir, "index"), GIT_WORK_TREE: resolve(workTree) };
	try {
		runGit(workTree, ["read-tree", baseHead], env);
		runGit(workTree, ["add", "-A", "--", "."], env);
		return runGit(workTree, ["diff", "--cached", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", baseHead], env);
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

export function collectHygiene(repoDir, baseHead) {
	const safeGit = args => {
		try { return runGit(repoDir, args); }
		catch { return ""; }
	};
	const statusLines = safeGit(["status", "--porcelain"]).split("\n").map(l => l.trimEnd()).filter(Boolean);
	const worktreeBlocks = safeGit(["worktree", "list", "--porcelain"]).trim().split(/\n\n+/).filter(Boolean);
	const worktrees = worktreeBlocks.map(block => {
		const pathLine = block.split("\n").find(l => l.startsWith("worktree "));
		const branchLine = block.split("\n").find(l => l.startsWith("branch "));
		return { path: pathLine?.slice(9) ?? "", branch: branchLine?.slice(7) };
	});
	const subagentBranches = safeGit(["branch", "--list", "pi-subagent/*"])
		.split("\n").map(l => l.replace(/^\*?\s+/, "").trim()).filter(Boolean);
	const diff = capturePatch(repoDir, baseHead || "HEAD");
	const commitsSinceBase = baseHead
		? Number(safeGit(["rev-list", "--count", `${baseHead}..HEAD`]).trim() || "0")
		: 0;
	return {
		dirtyFiles: statusLines,
		dirtyFileCount: statusLines.length,
		worktrees,
		extraWorktreeCount: Math.max(0, worktrees.length - 1),
		subagentBranches,
		lingeringSubagentBranches: subagentBranches.length,
		commitsSinceBase,
		diff,
	};
}

export function cleanupExtraWorktrees(repoDir) {
	try {
		const blocks = runGit(repoDir, ["worktree", "list", "--porcelain"]).trim().split(/\n\n+/).filter(Boolean);
		for (const block of blocks.slice(1)) {
			const pathLine = block.split("\n").find(l => l.startsWith("worktree "));
			if (pathLine) {
				try { runGit(repoDir, ["worktree", "remove", "--force", pathLine.slice(9)]); } catch {}
			}
		}
		try { runGit(repoDir, ["worktree", "prune"]); } catch {}
	} catch {}
}

export function taskPaths(benchRoot, taskId) {
	const dir = join(benchRoot, "tasks", taskId);
	return {
		dir,
		repoDir: join(dir, "repo"),
		promptFile: join(dir, "prompt.md"),
		policyFile: join(dir, "user-policy.json"),
		verifyFile: join(dir, "verify.mjs"),
	};
}
