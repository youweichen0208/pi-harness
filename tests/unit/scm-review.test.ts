import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPullRequest, scmReview } from "../../server/scm-review.js";
import { withScmLock } from "../../server/scm-operation.js";
import type { ReviewCommand } from "../../server/scm-review-types.js";

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture(empty = false) {
	const dir = mkdtempSync(join(tmpdir(), "pi-review-"));
	roots.push(dir);
	const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	const write = (path: string, content: string) => writeFileSync(join(dir, path), content);
	git("init", "-b", "main");
	git("config", "user.email", "test@example.invalid");
	git("config", "user.name", "Review test");
	git("config", "commit.gpgsign", "false");
	git("config", "core.hooksPath", join(dir, ".git", "no-hooks"));
	write("a.txt", "before\n");
	if (!empty) {
		git("add", ".");
		git("commit", "-m", "initial");
		git("switch", "-c", "feature/review");
	}
	const act = (cmd: ReviewCommand, cwd = dir) => scmReview(cwd, cmd, () => true);
	const info = async (cwd = dir) => (await act({ action: "info" }, cwd)).info!;
	return { dir, git, write, act, info };
}

describe("Review on a temporary Git worktree", () => {
	it("creates the first commit, preserving a literal path, Unicode and multiline message", { timeout: 30000 }, async () => {
		const { git, write, act, info } = fixture(true);
		const path = "-a[1] 文档.txt";
		write(path, "contents\n");
		const original = await info();
		expect(original.head).toBe("");
		expect(original.files).toHaveLength(2);
		await act({ action: "stage", revision: original.revision, path });
		const staged = await info();
		expect(staged.files.filter(f => f.staged).map(f => f.path)).toEqual([path]);
		await act({ action: "unstage", revision: staged.revision, path });
		const message = "feat: review \u0024(test)\n\nSecond line";
		const { commit } = await act({ action: "commit", revision: (await info()).revision, message, scope: "all" });
		expect(commit).toEqual(git("rev-parse", "HEAD"));
		expect(git("log", "-1", "--format=%B")).toBe(message);
		expect((await info()).files).toEqual([]);
	});
	it("only commits the staged version and rejects changes to the selection", { timeout: 30000 }, async () => {
		const { dir, git, write, act, info } = fixture();
		write("a.txt", "selected\n");
		git("add", "a.txt");
		const stale = await info();
		write("a.txt", "other contents\n");
		write("b.txt", "other\n");
		const commit = { action: "commit", revision: stale.revision, message: "selected", scope: "staged" } as const;
		await expect(act(commit)).rejects.toThrow("REVIEW_CHANGED");
		const { revision } = await info();
		await expect(act({ ...commit, revision, scope: "all" })).rejects.toThrow("REVIEW_CHANGED");
		await expect(act({ action: "stage", revision, path: "../another" })).rejects.toThrow("Invalid review selection");
		await expect(withScmLock(dir, () => true, () => act({ ...commit, revision }))).rejects.toThrow("Another Git operation");
		await act({ ...commit, revision });
		expect(git("show", "HEAD:a.txt")).toBe("selected");
		expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("other contents\n");
		expect((await info()).files.map(f => f.path)).toEqual(["a.txt", "b.txt"]);
	});
	it("never includes staged files outside the active project", { timeout: 30000 }, async () => {
		const { dir, git, write, act, info } = fixture();
		const sub = join(dir, "sub folder");
		mkdirSync(sub);
		write("sub folder/item.md", "new text\n");
		write("a.txt", "outside\n");
		git("add", ".");
		const state = await info(sub);
		expect(state.files.map(f => f.path)).toEqual(["item.md"]);
		expect(state.outsideStaged).toBe(true);
		await expect(act({ action: "commit", revision: state.revision, scope: "staged", message: "no" }, sub)).rejects.toThrow("REVIEW_BLOCKED");
		await expect(scmReview(dir, { action: "info" }, () => false)).rejects.toThrow("Workspace unavailable");
		git("reset", "-q", "HEAD", "--", "a.txt");
		await act({ action: "commit", revision: (await info(sub)).revision, scope: "staged", message: "inside" }, sub);
		expect(git("show", "HEAD:a.txt")).toBe("before");
	});
});

describe("GitHub PR flow with stubbed remote commands", () => {
	const pr = async () => {
		const { dir, git, info } = fixture();
		git("remote", "add", "origin", "git@github.com:owner/project.git");
		const state = await info();
		expect(state.repository).toBe("owner/project");
		const cmd = { action: "create-pr", head: state.head, branch: state.branch, repository: state.repository!, base: "main", title: "Subject with '", body: "Body\n\nDetails", draft: true, push: true } as const;
		return { dir, git, info, cmd };
	};
	const url = "https://github.com/owner/project/pull/42";
	const main = "a".repeat(40) + "\trefs/heads/main";
	it("requires publish consent and creates a draft only after pushing the reviewed SHA", { timeout: 30000 }, async () => {
		const { dir, git, info, cmd } = await pr();
		const calls: string[][] = [];
		let remote = main;
		const run = async (_cwd: string, args: string[], program = "git") => {
			calls.push([program, ...args]);
			return args[0] === "ls-remote" ? remote : args[1] === "list" ? "[]" : url;
		};
		await expect(createPullRequest(dir, { ...cmd, push: false }, () => {}, run)).rejects.toThrow("REVIEW_CHANGED");
		await expect(createPullRequest(dir, { ...cmd, base: cmd.branch }, () => {}, run)).rejects.toThrow();
		expect(calls).toHaveLength(0);
		const result = await createPullRequest(dir, cmd, () => {}, run);
		expect(result).toEqual({ pushed: true, url });
		expect(calls[0].slice(0, 3)).toEqual(["gh", "pr", "list"]);
		expect(calls[1]).toEqual(["git", "ls-remote", "--heads", "origin", "refs/heads/main", "refs/heads/feature/review"]);
		expect(calls[2]).toEqual(["git", "push", "--no-follow-tags", "origin", `${cmd.head}:refs/heads/feature/review`]);
		expect(calls[3]).toEqual(["gh", "pr", "create", "--repo", "owner/project", "--head", "feature/review", "--base", "main", "--title", cmd.title, "--body", cmd.body, "--draft"]);
		git("update-ref", "refs/remotes/origin/feature/review", cmd.head);
		expect((await info()).published).toBe(true);
		await expect(createPullRequest(dir, { ...cmd, push: false }, () => {}, run)).rejects.toThrow("REMOTE_CHANGED");
		remote += `\n${cmd.head}\trefs/heads/feature/review`;
		calls.length = 0;
		await createPullRequest(dir, { ...cmd, push: false, draft: false }, () => {}, run);
		expect(calls).toHaveLength(3);
		expect(calls[2]).not.toContain("--draft");
	});
	it("publishes the exact commit to a disposable bare remote before requesting a PR", { timeout: 30000 }, async () => {
		const { dir, git, cmd } = await pr();
		const bare = mkdtempSync(join(tmpdir(), "pi-review-origin-"));
		roots.push(bare);
		git("init", "--bare", bare);
		git("push", bare, "main");
		git("commit", "--allow-empty", "-m", "pending PR");
		const head = git("rev-parse", "HEAD");
		const result = await createPullRequest(dir, { ...cmd, head }, () => {}, async (_cwd, args, program) => {
			if (program === "gh") {
				if (args[1] === "list") return "[]";
				expect(git("--git-dir=" + bare, "rev-parse", "refs/heads/feature/review")).toBe(head);
				return url;
			}
			expect(["push", "ls-remote"]).toContain(args[0]);
			expect(args[2]).toBe("origin");
			return git(args[0], args[1], bare, ...args.slice(3));
		});
		expect(result).toEqual({ pushed: true, url });
		expect(git("--git-dir=" + bare, "rev-parse", "refs/heads/main")).toBe(cmd.head);
	});
	it("does not publish when the base is missing or has the same SHA", { timeout: 30000 }, async () => {
		const { dir, cmd } = await pr();
		for (const [output, code] of [["", "BASE_UNAVAILABLE"], [cmd.head + "\trefs/heads/main", "NO_PR_CHANGES"]]) {
			await expect(createPullRequest(dir, cmd, () => {}, async (_cwd, args) => {
				if (args[1] === "list") return "[]";
				expect(args[0]).toBe("ls-remote");
				return output;
			})).rejects.toThrow(code);
		}
	});
	it("links existing PRs, handles partial success and blocks workspace changes", { timeout: 30000 }, async () => {
		const { dir, git, info, cmd } = await pr();
		let count = 0;
		const existing = await createPullRequest(dir, cmd, () => {}, async () => { count++; return JSON.stringify([{ url, isCrossRepository: false }]); });
		expect(existing).toEqual({ existing: true, url });
		expect(count).toBe(1);
		const result = await createPullRequest(dir, cmd, () => {}, async (_cwd, args) => {
			if (args[0] === "ls-remote") return main;
			if (args[1] === "create") throw Error("PR failed");
			return "[]";
		});
		expect(result).toEqual({ pushed: true, error: "PR failed" });
		await expect(createPullRequest(dir, cmd, () => { throw Error("workspace closed"); }, async () => "[]")).rejects.toThrow("workspace closed");
		git("remote", "set-url", "--push", "origin", "https://github.com/other/repo.git");
		expect((await info()).repository).toBeUndefined();
		await expect(createPullRequest(dir, cmd, () => {}, async () => "[]")).rejects.toThrow("Invalid GitHub destination");
	});
});
