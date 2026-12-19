import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { worktreeArea } from "../../server/pi/extensions/agent-history.js";
import { confine, create, discard, finish, inspect, sweep, type Outcome } from "../../server/pi/extensions/agent-worktree.js";

vi.setConfig({ testTimeout: 30_000 });
const posix = process.platform !== "win32";
const saved = { ...process.env };
beforeAll(() => {
	for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
	process.env.GIT_CONFIG_GLOBAL = devNull;
	process.env.GIT_CONFIG_NOSYSTEM = "1";
});
afterAll(() => {
	for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
	Object.assign(process.env, saved);
});

const sandboxes: string[] = [];
afterEach(() => { for (const dir of sandboxes.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function sandbox() {
	const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-worktree-")));
	sandboxes.push(dir);
	return dir;
}
function git(cwd: string, ...args: string[]) {
	return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
}
const put = (root: string, file: string, text: string | Buffer) => {
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), text);
};
function repo(files: Record<string, string> = { "README.md": "hello\n", "src/app.ts": "export {}\n", ".gitignore": "node_modules/\n" }) {
	const dir = sandbox(), root = join(dir, "repo"), area = join(dir, "area");
	mkdirSync(root);
	mkdirSync(area);
	git(root, "init", "-q");
	for (const [file, text] of Object.entries(files)) put(root, file, text);
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "init");
	return { dir, root, area, head: git(root, "rev-parse", "HEAD") };
}
const meta = (area: string, id: string) => join(area, id + ".json");
const metas = (area: string) => readdirSync(area).filter(name => name.endsWith(".json"));
const setPid = (area: string, id: string, pid: number) => {
	const file = meta(area, id);
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pid }));
};
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const kept = (outcome: Outcome) => {
	if (!outcome.changed) throw Error("expected a kept worktree, got " + JSON.stringify(outcome));
	return outcome;
};

it("creates a detached worktree at HEAD whose working directory mirrors the parent's sub-directory", async () => {
	const { root, area, head } = repo();
	const info = await inspect(join(root, "src"));
	expect(info).toEqual({ root, prefix: "src/", base: head, dirty: false });
	const id = randomUUID();
	const tree = await create(info, area, id, "A");
	expect(tree).toMatchObject({ id, path: join(area, id), cwd: join(area, id, "src") });
	expect(readFileSync(join(tree.cwd, "app.ts"), "utf8")).toBe("export {}\n");
	expect(git(tree.path, "rev-parse", "HEAD")).toBe(head);
	expect(git(tree.path, "branch", "--show-current")).toBe("");
	expect(existsSync(meta(area, id))).toBe(true);
	expect(git(root, "worktree", "list", "--porcelain")).toContain(tree.path.replaceAll("\\", "/"));
});

it("starts at the repository root when the parent works at the top level, and reports uncommitted parent changes", async () => {
	const { root, area } = repo();
	put(root, "README.md", "edited\n");
	put(root, "notes.txt", "untracked\n");
	const info = await inspect(root);
	expect(info).toMatchObject({ prefix: "", dirty: true });
	const tree = await create(info, area, randomUUID(), "A");
	expect(tree.cwd).toBe(tree.path);
	expect(readFileSync(join(tree.path, "README.md"), "utf8")).toBe("hello\n");
	expect(existsSync(join(tree.path, "notes.txt"))).toBe(false);
});

it("falls back to the worktree root when the parent's directory does not exist at the base commit", async () => {
	const { root, area } = repo();
	mkdirSync(join(root, "scratch"));
	const tree = await create(await inspect(join(root, "scratch")), area, randomUUID(), "A");
	expect(tree.cwd).toBe(tree.path);
});

it("explains why isolation is impossible outside a repository and in a repository without commits", async () => {
	const dir = sandbox();
	await expect(inspect(dir)).rejects.toThrow(/git repository/i);
	git(dir, "init", "-q");
	await expect(inspect(dir)).rejects.toThrow(/no commits/i);
});

it("removes the worktree of an unchanged child, ignoring ignored files, and leaves no branch behind", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "A");
	put(tree.path, "node_modules/pkg/index.js", "ignored\n");
	expect(await finish(tree)).toEqual({ changed: false });
	expect(existsSync(tree.path)).toBe(false);
	expect(metas(area)).toEqual([]);
	expect(git(root, "worktree", "list", "--porcelain")).not.toContain(tree.id);
	expect(git(root, "branch", "--list", "pi-subagent/*")).toBe("");
});

it("snapshots a changed worktree on a named branch and keeps it, leaving the parent checkout untouched", async () => {
	const { root, area, head } = repo();
	const info = await inspect(root);
	const tree = await create(info, area, randomUUID(), "Writer");
	put(tree.path, "README.md", "changed\n");
	put(tree.path, "src/new.ts", "export const n = 1\n");
	rmSync(join(tree.path, "src", "app.ts"));
	const outcome = kept(await finish(tree));
	expect(outcome).toMatchObject({ path: tree.path, base: head.slice(0, 12), fileCount: 3, insertions: 2, deletions: 2 });
	expect(outcome.files.sort()).toEqual(["README.md", "src/app.ts", "src/new.ts"]);
	expect(outcome.branch).toMatch(/^pi-subagent\/[0-9a-f]{8}$/);
	expect(git(tree.path, "branch", "--show-current")).toBe(outcome.branch);
	expect(git(root, "show", `${outcome.branch}:src/new.ts`)).toBe("export const n = 1");
	expect(git(root, "log", "-1", "--format=%an", outcome.branch!)).toBe("Pi Subagent");
	expect(git(root, "rev-list", "--count", `${head}..${outcome.branch}`)).toBe("1");
	expect(existsSync(tree.path)).toBe(true);
	expect(metas(area)).toEqual([]);
	expect(git(root, "status", "--porcelain")).toBe("");
	expect(readFileSync(join(root, "README.md"), "utf8")).toBe("hello\n");
	expect(git(root, "rev-parse", "HEAD")).toBe(head);
});

it("keeps a worktree whose child committed its own work, without adding a snapshot commit", async () => {
	const { root, area, head } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Committer");
	put(tree.path, "done.txt", "done\n");
	git(tree.path, "add", "-A");
	git(tree.path, "commit", "-q", "-m", "child work");
	const outcome = kept(await finish(tree));
	expect(outcome.files).toEqual(["done.txt"]);
	expect(git(root, "rev-list", "--count", `${head}..${outcome.branch}`)).toBe("1");
});

it("keeps the child's own branch name instead of inventing one", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Brancher");
	git(tree.path, "switch", "-q", "-c", "feature/x");
	put(tree.path, "x.txt", "x\n");
	expect(kept(await finish(tree)).branch).toBe("feature/x");
	expect(git(root, "branch", "--list", "pi-subagent/*")).toBe("");
});

it("caps the reported file list and treats binary files as changed files without line counts", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Many");
	for (let i = 0; i < 40; i++) put(tree.path, `gen/file-${String(i).padStart(2, "0")}.txt`, "x\n");
	put(tree.path, "blob.bin", Buffer.from([0, 1, 2, 0, 255]));
	put(tree.path, "z".repeat(200) + ".txt", "long\n");
	const outcome = kept(await finish(tree));
	expect(outcome.fileCount).toBe(42);
	expect(outcome.files).toHaveLength(30);
	expect(outcome.files.every(file => file.length <= 160)).toBe(true);
	expect(outcome).toMatchObject({ insertions: 41, deletions: 0 });
});

it("does not treat rewriting a file with identical content as work", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Touch");
	put(tree.path, "README.md", "hello\n");
	expect(await finish(tree)).toEqual({ changed: false });
	expect(existsSync(tree.path)).toBe(false);
});

it("finishes more than once without harm", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Twice");
	put(tree.path, "a.txt", "a\n");
	const first = kept(await finish(tree));
	expect(kept(await finish(tree))).toMatchObject({ branch: first.branch, files: ["a.txt"] });
	const gone = await create(await inspect(root), area, randomUUID(), "Gone");
	expect(await finish(gone)).toEqual({ changed: false });
	expect(await finish(gone)).toMatchObject({ changed: false });
});

it.skipIf(!posix)("never runs hooks or asks for a signature while provisioning and snapshotting", async () => {
	const { dir, root, area } = repo();
	const marker = join(dir, "hook-ran");
	mkdirSync(join(root, ".git", "hooks"), { recursive: true });
	for (const hook of ["post-checkout", "pre-commit", "commit-msg", "post-commit"]) {
		const file = join(root, ".git", "hooks", hook);
		writeFileSync(file, `#!/bin/sh\necho ${hook} >> '${marker}'\nexit 1\n`, { mode: 0o755 });
	}
	git(root, "config", "commit.gpgsign", "true");
	git(root, "config", "gpg.program", join(dir, "no-such-gpg"));
	const tree = await create(await inspect(root), area, randomUUID(), "Hooks");
	put(tree.path, "a.txt", "a\n");
	const outcome = kept(await finish(tree));
	expect(outcome.branch).toBeTruthy();
	expect(existsSync(marker)).toBe(false);
	expect(git(root, "log", "-1", "--format=%s", outcome.branch!)).toContain("pi-harness subagent snapshot");
});

it("is not redirected by repository-location variables inherited from the environment", async () => {
	const { root, area } = repo();
	const other = repo({ "other.txt": "other\n" });
	const before = git(other.root, "rev-parse", "HEAD");
	Object.assign(process.env, { GIT_DIR: join(other.root, ".git"), GIT_WORK_TREE: other.root, GIT_INDEX_FILE: join(other.root, ".git", "index") });
	try {
		const info = await inspect(root);
		expect(info.root).toBe(root);
		const tree = await create(info, area, randomUUID(), "Env");
		put(tree.path, "a.txt", "a\n");
		kept(await finish(tree));
	} finally {
		for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete process.env[key];
	}
	expect(git(other.root, "rev-parse", "HEAD")).toBe(before);
	expect(git(other.root, "status", "--porcelain")).toBe("");
});

it("never snapshots into an enclosing repository when the worktree's own .git is gone", async () => {
	const dir = sandbox(), outer = join(dir, "outer"), area = join(outer, ".data", "area");
	mkdirSync(area, { recursive: true });
	git(outer, "init", "-q");
	put(outer, "tracked.txt", "t\n");
	git(outer, "add", "tracked.txt");
	git(outer, "commit", "-q", "-m", "init");
	const { root } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Orphaned");
	put(tree.path, "precious.txt", "keep me\n");
	rmSync(join(tree.path, ".git"));
	const outcome = kept(await finish(tree));
	expect(outcome.note).toMatch(/not a git worktree/i);
	expect(existsSync(join(tree.path, "precious.txt"))).toBe(true);
	expect(git(outer, "rev-list", "--count", "HEAD")).toBe("1");
	expect(git(outer, "diff", "--cached", "--name-only")).toBe("");
});

it("leaves a worktree alone when the child replaced its .git link with a repository of its own", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Nested");
	rmSync(join(tree.path, ".git"));
	git(tree.path, "init", "-q");
	put(tree.path, "mine.txt", "mine\n");
	const outcome = kept(await finish(tree));
	expect(outcome.note).toMatch(/not a git worktree/i);
	expect(outcome.branch).toBeUndefined();
	expect(existsSync(join(tree.path, "mine.txt"))).toBe(true);
	expect(git(tree.path, "rev-list", "--all", "--count")).toBe("0");
	expect(git(tree.path, "diff", "--cached", "--name-only")).toBe("");
});

it("reports a worktree that vanished instead of failing", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Vanished");
	rmSync(tree.path, { recursive: true, force: true });
	expect(await finish(tree)).toMatchObject({ changed: false, note: expect.stringMatching(/gone/i) });
	expect(metas(area)).toEqual([]);
	expect(git(root, "worktree", "list", "--porcelain")).not.toContain(tree.id);
});

it("rolls back completely when git cannot create the worktree", async () => {
	const { root, area } = repo();
	const info = await inspect(root);
	await expect(create({ ...info, base: "0".repeat(40) }, area, randomUUID(), "Broken")).rejects.toThrow();
	expect(readdirSync(area)).toEqual([]);
	expect(git(root, "worktree", "list", "--porcelain").split("\n\n")).toHaveLength(1);
});

it("discards a worktree that never started", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Unused");
	put(tree.path, "a.txt", "a\n");
	await discard(tree);
	expect(readdirSync(area)).toEqual([]);
	expect(git(root, "worktree", "list", "--porcelain")).not.toContain(tree.id);
	await expect(discard(tree)).resolves.toBeUndefined();
});

it("provisions several worktrees from one repository at the same time", async () => {
	const { root, area } = repo();
	const info = await inspect(root);
	const trees = await Promise.all(Array.from({ length: 4 }, (_, i) => create(info, area, randomUUID(), "P" + i)));
	trees.forEach((tree, i) => put(tree.path, `p${i}.txt`, "x\n"));
	const outcomes = await Promise.all(trees.map(finish));
	expect(outcomes.map(o => kept(o).files)).toEqual([["p0.txt"], ["p1.txt"], ["p2.txt"], ["p3.txt"]]);
	expect(new Set(outcomes.map(o => kept(o).branch)).size).toBe(4);
});

it("recovers orphans of a crashed process: removes clean ones, snapshots dirty ones, and reports both", async () => {
	const { root, area } = repo();
	const info = await inspect(root);
	const clean = await create(info, area, randomUUID(), "Clean");
	const dirty = await create(info, area, randomUUID(), "Dirty");
	put(dirty.path, "wip.txt", "wip\n");
	for (const tree of [clean, dirty]) setPid(area, tree.id, deadPid());
	const recovered = await sweep(area, new Set());
	expect(recovered.map(r => [r.name, r.outcome.changed]).sort()).toEqual([["Clean", false], ["Dirty", true]]);
	expect(existsSync(clean.path)).toBe(false);
	expect(existsSync(dirty.path)).toBe(true);
	expect(metas(area)).toEqual([]);
	const branch = kept(recovered.find(r => r.name === "Dirty")!.outcome).branch;
	expect(git(root, "show", `${branch}:wip.txt`)).toBe("wip");
});

it("leaves alone what a live owner may still be using", async () => {
	const { root, area } = repo();
	const info = await inspect(root);
	const mine = await create(info, area, randomUUID(), "Mine");
	const theirs = await create(info, area, randomUUID(), "Theirs");
	setPid(area, theirs.id, process.ppid);
	put(mine.path, "a.txt", "a\n");
	put(theirs.path, "b.txt", "b\n");
	expect(await sweep(area, new Set([mine.id]))).toEqual([]);
	expect(metas(area).sort()).toEqual([mine.id + ".json", theirs.id + ".json"].sort());
	expect(git(mine.path, "status", "--porcelain")).toContain("a.txt");
	expect(git(theirs.path, "branch", "--show-current")).toBe("");
});

it("retries its own process's unfinished worktrees once nothing is running them", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Stale");
	expect((await sweep(area, new Set())).map(r => r.name)).toEqual(["Stale"]);
	expect(existsSync(tree.path)).toBe(false);
	expect(git(root, "worktree", "list", "--porcelain")).not.toContain(tree.id);
});

it("cleans up the record of a worktree that was never created", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Early");
	rmSync(tree.path, { recursive: true, force: true });
	git(root, "worktree", "prune");
	setPid(area, tree.id, deadPid());
	expect((await sweep(area, new Set())).map(r => r.outcome.changed)).toEqual([false]);
	expect(readdirSync(area)).toEqual([]);
});

it.skipIf(!posix)("ignores records it cannot trust and never follows a symlink out of its directory", async () => {
	const { dir, root, area } = repo();
	const victim = join(dir, "victim");
	put(victim, "precious.txt", "keep\n");
	const info = await inspect(root);
	const base = { v: 1, name: "X", repo: root, base: info.base, pid: deadPid(), created: Date.now() };
	writeFileSync(join(area, "garbage.json"), "{ not json");
	writeFileSync(join(area, "mismatch.json"), JSON.stringify({ ...base, id: "other" }));
	writeFileSync(join(area, "traversal.json"), JSON.stringify({ ...base, id: ".." }));
	writeFileSync(join(area, "relative.json"), JSON.stringify({ ...base, id: "relative", repo: "relative/path" }));
	writeFileSync(join(area, "badsha.json"), JSON.stringify({ ...base, id: "badsha", base: "--help" }));
	symlinkSync(victim, join(area, "linked"));
	writeFileSync(join(area, "linked.json"), JSON.stringify({ ...base, id: "linked" }));
	await sweep(area, new Set());
	expect(readFileSync(join(victim, "precious.txt"), "utf8")).toBe("keep\n");
	for (const name of ["garbage", "mismatch", "traversal", "relative", "badsha"]) expect(existsSync(join(area, name + ".json")), name).toBe(true);
});

it("lets write and edit touch only files inside the worktree", async () => {
	const { root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Confined");
	const { write, edit } = confine(tree);
	const inside = join(tree.path, "src", "deep", "new.txt");
	await write.mkdir(dirname(inside));
	await write.writeFile(inside, "ok");
	await edit.writeFile(join(tree.path, "README.md"), "edited");
	expect(await edit.readFile(join(tree.path, "README.md"))).toEqual(Buffer.from("edited"));
	await expect(edit.access(join(tree.path, "README.md"))).resolves.toBeUndefined();
	const outside = [join(root, "README.md"), join(tree.path, "..", "escape.txt"), join(area, tree.id + "-sibling", "x.txt"), resolve(tree.path, "..", "..", "x")];
	mkdirSync(join(area, tree.id + "-sibling"));
	for (const path of outside) {
		await expect(write.writeFile(path, "x")).rejects.toThrow(/outside this isolated worktree/);
		await expect(write.mkdir(dirname(path))).rejects.toThrow(/outside this isolated worktree/);
		await expect(edit.writeFile(path, "x")).rejects.toThrow(/outside this isolated worktree/);
		await expect(edit.readFile(path)).rejects.toThrow(/outside this isolated worktree/);
		await expect(edit.access(path)).rejects.toThrow(/outside this isolated worktree/);
	}
	expect(readFileSync(join(root, "README.md"), "utf8")).toBe("hello\n");
	expect(existsSync(join(area, "escape.txt"))).toBe(false);
});

it.skipIf(!posix)("refuses to write through a symlink that leaves the worktree, even a dangling one", async () => {
	const { dir, root, area } = repo();
	const tree = await create(await inspect(root), area, randomUUID(), "Links");
	const outside = join(dir, "outside");
	mkdirSync(outside);
	symlinkSync(outside, join(tree.path, "link"));
	symlinkSync(join(outside, "new.txt"), join(tree.path, "dangling"));
	symlinkSync(join(tree.path, "README.md"), join(tree.path, "inner"));
	const { write } = confine(tree);
	await expect(write.writeFile(join(tree.path, "link", "f.txt"), "x")).rejects.toThrow(/outside this isolated worktree/);
	await expect(write.writeFile(join(tree.path, "dangling"), "x")).rejects.toThrow(/outside this isolated worktree/);
	expect(readdirSync(outside)).toEqual([]);
	await expect(write.writeFile(join(tree.path, "inner"), "x")).resolves.toBeUndefined();
	// An intra-worktree symlink combined with `..` must never let a direct caller escape via un-resolved fs paths.
	mkdirSync(join(tree.path, "a", "b"), { recursive: true });
	symlinkSync(tree.path, join(tree.path, "a", "b", "loop"));
	await write.writeFile(join(tree.path, "a", "b", "loop", "..", "stay.txt"), "safe");
	expect(existsSync(join(area, "stay.txt"))).toBe(false);
	expect(readFileSync(join(tree.path, "a", "b", "stay.txt"), "utf8")).toBe("safe");
});

it("keeps a session's worktrees in a private directory that is only created when one is needed", () => {
	const data = sandbox();
	expect(() => worktreeArea(data, "parent", false)).toThrow(/ENOENT/);
	expect(existsSync(join(data, "pi"))).toBe(false);
	const area = worktreeArea(data, "parent", true);
	expect(area).toBe(join(data, "pi", "subagents", "parent", "worktrees"));
	if (posix) expect(statSync(area).mode & 0o777).toBe(0o700);
	expect(worktreeArea(data, "parent", true)).toBe(area);
	expect(worktreeArea(data, "parent", false)).toBe(area);
});

it.skipIf(!posix)("refuses a worktree directory that is a link leading out of the session's directory", () => {
	const data = sandbox(), elsewhere = sandbox();
	const area = worktreeArea(data, "parent", true);
	rmSync(area, { recursive: true });
	symlinkSync(elsewhere, area);
	expect(() => worktreeArea(data, "parent", true)).toThrow(/Unsafe worktree directory/);
	expect(() => worktreeArea(data, "parent", false)).toThrow(/Unsafe worktree directory/);
	expect(readdirSync(elsewhere)).toEqual([]);
});

it("rejects a session id that could point outside the subagents directory", () => {
	const data = sandbox();
	for (const id of ["..", "../escape", "a/b", ""]) expect(() => worktreeArea(data, id, true), id).toThrow(/Invalid subagent identity/);
	expect(existsSync(join(data, "pi"))).toBe(false);
});
