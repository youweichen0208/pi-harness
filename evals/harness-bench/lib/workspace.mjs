import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";

const GIT_LOCATION_KEYS = [
	"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX",
	"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE",
	"GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_QUARANTINE_PATH",
];

function cleanGitEnv() {
	const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
	for (const key of GIT_LOCATION_KEYS) delete env[key];
	return env;
}

export function runGit(cwd, args) {
	return execFileSync("git", [
		"-c", "user.name=Bench",
		"-c", "user.email=bench@pi-harness.invalid",
		"-c", "commit.gpgsign=false",
		"-c", "core.fsmonitor=false",
		"-c", "gc.auto=0",
		...args,
	], { cwd, env: cleanGitEnv(), encoding: "utf8", timeout: 30000 });
}

export function prepareTaskWorkspace(sourceRepoDir, targetDir) {
	mkdirSync(targetDir, { recursive: true });
	cpSync(sourceRepoDir, targetDir, { recursive: true });
	runGit(targetDir, ["init", "-q"]);
	runGit(targetDir, ["add", "-A"]);
	runGit(targetDir, ["commit", "-q", "-m", "initial baseline"]);
	const baseHead = runGit(targetDir, ["rev-parse", "HEAD"]).trim();
	return { cwd: targetDir, baseHead };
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
	const diff = safeGit(["diff", baseHead || "HEAD"]);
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
