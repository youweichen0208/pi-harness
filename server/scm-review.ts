import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { runScm, withScmLock } from "./scm-operation.js";
import type { ReviewCommand, ReviewFile, ReviewInfo, ReviewResult } from "./scm-review-types.js";

function gitHubRepo(url: string) {
	const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url);
	return match?.[1];
}

async function headOf(cwd: string) {
	const [head, branch] = await Promise.all([
		runScm(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], "git", { allow: [1] }),
		runScm(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], "git", { allow: [1] }),
	]);
	return { head, branch };
}

/** Never transmit the remote URL (it may contain credentials). Only support a single
 * GitHub origin and require the fetch and push destinations to match. */
async function remoteOf(cwd: string, branch: string, head: string) {
	const url = (push: boolean) => runScm(cwd, ["remote", "get-url", ...(push ? ["--push"] : []), "--all", "origin"], "git", { allow: [2] });
	const [fetch, push] = await Promise.all([url(false), url(true)]);
	const repository = gitHubRepo(push);
	if (!repository || repository !== gitHubRepo(fetch)) return { published: false };
	const [base, remoteHead] = await Promise.all([
		runScm(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], "git", { allow: [1] }),
		branch && runScm(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], "git", { allow: [1] }),
	]);
	return { repository, defaultBase: base.replace(/^refs\/remotes\/origin\//, ""), published: !!head && head === remoteHead };
}

async function reviewInfo(cwd: string): Promise<ReviewInfo> {
	const raw = (args: string[]) => runScm(cwd, args, "git", { raw: true });
	const [{ head, branch }, prefixLine, status, index] = await Promise.all([
		headOf(cwd),
		raw(["rev-parse", "--show-prefix"]),
		raw(["status", "--porcelain=v1", "--no-renames", "--untracked-files=all", "-z", "--", "."]),
		raw(["diff", "--cached", "--raw", "--no-renames", "--no-abbrev", "--no-relative", "-z"]),
	]);
	const prefix = prefixLine.replace(/\r?\n$/, "");
	const files: ReviewFile[] = status.split("\0").filter(Boolean).map(record => {
		// --no-renames gives a separate status record for each path, including both sides of a move.
		const code = record.slice(0, 2);
		const path = record.slice(3);
		if (!path.startsWith(prefix) || path.includes("\uFFFD")) throw Error("Unsupported Git path");
		return {
			path: path.slice(prefix.length),
			staged: code[0] !== " " && code[0] !== "?",
			unstaged: code[1] !== " ",
			conflict: code.includes("U") || code === "AA" || code === "DD",
		};
	});
	// git commit includes the entire index, even when the project is a subdirectory.
	const outsideStaged = !!prefix && index.split("\0").some((path, i) => i % 2 === 1 && !path.startsWith(prefix));
	const hash = createHash("sha256").update(JSON.stringify([head, branch, status, index]));
	const pending = files.filter(file => file.unstaged);
	for (let i = 0; i < pending.length; i += 32) {
		const stamps = await Promise.all(pending.slice(i, i + 32).map(async file => {
			const stat = await lstat(join(cwd, file.path), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") throw error;
			});
			return stat ? `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}` : "-";
		}));
		hash.update(JSON.stringify(stamps));
	}
	const [subject, remote] = await Promise.all([
		head && runScm(cwd, ["log", "-1", "--format=%s", head]),
		remoteOf(cwd, branch, head),
	]);
	return { branch, head, subject, files, revision: hash.digest("hex"), outsideStaged, ...remote };
}

function text(value: unknown, max: number, optional = false) {
	if (typeof value !== "string" || (!optional && !value.trim()) || value.includes("\0") || Buffer.byteLength(value) > max) throw Error("Invalid review input");
	return value.trim();
}

function pullUrl(value: unknown, repository: string) {
	if (typeof value !== "string") return;
	const prefix = `https://github.com/${repository}/pull/`;
	if (value.toLowerCase().startsWith(prefix.toLowerCase()) && /^\d+$/.test(value.slice(prefix.length))) return value;
}

type PullRequest = Extract<ReviewCommand, { action: "create-pr" }>;
export async function createPullRequest(cwd: string, cmd: PullRequest, check: () => void, run = runScm): Promise<ReviewResult> {
	const { head, branch } = await headOf(cwd);
	if (!head || !branch || head !== cmd.head || branch !== cmd.branch) throw Error("REVIEW_CHANGED");
	const { repository, published } = await remoteOf(cwd, branch, head);
	if (!repository || repository !== cmd.repository || typeof cmd.push !== "boolean" || typeof cmd.draft !== "boolean") throw Error("Invalid GitHub destination");
	const base = text(cmd.base, 1024), title = text(cmd.title, 1024), body = text(cmd.body, 60000, true);
	if (base === branch || base.startsWith("-") || branch.startsWith("-") || /[\r\n]/.test(title)) throw Error("Invalid pull request");
	await runScm(cwd, ["check-ref-format", `refs/heads/${base}`]);
	if (!published && !cmd.push) throw Error("REVIEW_CHANGED");
	check();
	// Verify that gh can read this repository before any push, and handle an existing
	// PR, e.g. after a previous request whose response was lost.
	const open = await run(cwd, ["pr", "list", "--repo", repository, "--head", branch, "--base", base, "--state", "open", "--json", "url,isCrossRepository", "--limit", "20"], "gh");
	const existing = (JSON.parse(open) as { url: string; isCrossRepository: boolean }[]).find(pr => pr.isCrossRepository === false);
	if (existing) {
		const url = pullUrl(existing.url, repository);
		if (!url) throw Error("Unexpected GitHub response");
		return { url, existing: true };
	}
	// A tracking ref is only a local hint. Confirm both branches against origin
	// before publishing or creating a PR against a remote commit we didn't review.
	check();
	const remote = await run(cwd, ["ls-remote", "--heads", "origin", `refs/heads/${base}`, `refs/heads/${branch}`]);
	const refs = new Map(remote.split("\n").map(line => {
		const [oid, ref] = line.split("\t");
		return [ref, oid];
	}));
	if (!refs.has(`refs/heads/${base}`)) throw Error("BASE_UNAVAILABLE");
	const remoteHead = refs.get(`refs/heads/${branch}`);
	if (!cmd.push && remoteHead !== head) throw Error("REMOTE_CHANGED");
	if (refs.get(`refs/heads/${base}`) === head) throw Error("NO_PR_CHANGES");
	const current = await headOf(cwd);
	if (current.head !== head || current.branch !== branch || (await remoteOf(cwd, branch, head)).repository !== repository) throw Error("REVIEW_CHANGED");
	check();
	// Use the exact reviewed commit, never force, and never let gh publish implicitly.
	const pushed = cmd.push && remoteHead !== head;
	if (pushed) await run(cwd, ["push", "--no-follow-tags", "origin", `${head}:refs/heads/${branch}`]);
	try {
		check();
		const out = await run(cwd, ["pr", "create", "--repo", repository, "--head", branch, "--base", base, "--title", title, "--body", body, ...(cmd.draft ? ["--draft"] : [])], "gh");
		const url = pullUrl(out.split(/\r?\n/).at(-1), repository);
		if (!url) throw Error("Unexpected GitHub response");
		return { pushed, url };
	} catch (error) {
		return { pushed, error: (error as Error).message };
	}
}

export async function scmReview(cwd: string, cmd: ReviewCommand, admit: () => boolean): Promise<ReviewResult> {
	if (!admit()) throw Error("Workspace unavailable");
	if (cmd.action === "info") {
		const info = await reviewInfo(cwd);
		if (!admit()) throw Error("Workspace unavailable");
		return { info };
	}
	return withScmLock(cwd, admit, async check => {
		if (cmd.action === "create-pr") return createPullRequest(cwd, cmd, check);
		if (!["commit", "stage", "unstage"].includes(cmd.action)) throw Error("Invalid review action");
		const info = await reviewInfo(cwd);
		if (cmd.revision !== info.revision) throw Error("REVIEW_CHANGED");
		const { files, head } = info;
		if (cmd.action !== "commit") {
			const stage = cmd.action === "stage";
			const path = cmd.path;
			if (!files.some(file => (path === undefined || file.path === path) && (stage ? file.unstaged : file.staged))) throw Error("Invalid review selection");
			const args = stage ? ["add", "-A"] : head ? ["reset", "-q", "HEAD"] : ["rm", "--cached", "-r", "-f"];
			check();
			await runScm(cwd, ["--literal-pathspecs", ...args, "--", path ?? "."]);
			return {};
		}
		const message = text(cmd.message, 16384);
		if (info.outsideStaged || files.some(file => file.conflict) || !files.length) throw Error("REVIEW_BLOCKED");
		const staged = files.some(file => file.staged);
		if (cmd.scope !== (staged ? "staged" : "all")) throw Error("REVIEW_CHANGED");
		if (!staged) {
			check();
			await runScm(cwd, ["add", "-A", "--", "."]);
		}
		check();
		await runScm(cwd, ["commit", "-m", message]);
		return { commit: await runScm(cwd, ["rev-parse", "--verify", "HEAD"]) };
	});
}
