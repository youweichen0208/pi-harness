import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prepareTaskWorkspace, runGit } from "../evals/harness-bench/lib/workspace.mjs";

test("preparation recursively removes agent context, prior git history and remotes", t => {
	const tmp = mkdtempSync(join(tmpdir(), "clean-"));
	t.after(() => rmSync(tmp, { recursive: true, force: true }));
	const source = join(tmp, "source"), dest = join(tmp, "work");
	for (const dir of ["", "a/b"]) {
		for (const name of ["AGENTS.md", "AGENTS.MD", "AGENTS.override.md", "CLAUDE.md", "CLAUDE.MD", ".mcp.json",
			".github/copilot-instructions.md", ".pi/agents/e.md", ".agents/skills/k/SKILL.md", ".claude/x", ".cursor/x", "kept"]) {
			const path = join(source, dir, name);
			mkdirSync(join(path, ".."), { recursive: true });
			writeFileSync(path, name);
		}
	}
	runGit(source, ["init", "-q"]);
	runGit(source, ["remote", "add", "origin", "https://example.invalid"]);
	runGit(source, ["commit", "--allow-empty", "-qm", "secret"]);
	const { removed } = prepareTaskWorkspace(source, dest);
	assert.equal(runGit(dest, ["rev-list", "--count", "HEAD"]).trim(), "1");
	assert.equal(runGit(dest, ["remote"]).trim(), "");
	assert.ok(removed.includes("a/b/.pi/agents/e.md"));
	assert.deepEqual(runGit(dest, ["ls-files"]).trim().split("\n"), ["a/b/kept", "kept"]);
	assert.ok(readdirSync(source).includes(".cursor"));
});

test("snapshots read the primary tree through a trusted index even if the agent overwrites its repository config", async t => {
	const { capturePatch, restorePatch, freezeBaseline } = await import("../evals/harness-bench/lib/workspace.mjs");
	const tmp = mkdtempSync(join(tmpdir(), "index-"));
	t.after(() => rmSync(tmp, { recursive: true, force: true }));
	const src = join(tmp, "src"), dest = join(tmp, "work"), ref = join(tmp, "ref"), replay = join(tmp, "replay");
	mkdirSync(src);
	writeFileSync(join(src, "x"), "x");
	const { baseHead } = prepareTaskWorkspace(src, dest);
	freezeBaseline(dest, ref);
	writeFileSync(join(dest, ".git/config"), "invalid ---");
	writeFileSync(join(dest, "x"), "y");
	writeFileSync(join(dest, "new"), Buffer.from([1, 0, 4]));
	const patch = capturePatch(ref, baseHead, dest);
	restorePatch(ref, baseHead, patch, replay);
	assert.equal(readFileSync(join(replay, "x"), "utf8"), "y");
	assert.deepEqual(readFileSync(join(replay, "new")), Buffer.from([1, 0, 4]));
});

test("an unchanged submission is replayable for grading a timeout or an empty answer", async t => {
	const tmp=mkdtempSync(join(tmpdir(),"wave-empty-"));
	t.after(()=>rmSync(tmp,{recursive:true,force:true}));
	const {capturePatch,freezeBaseline,restorePatch}=await import("../evals/harness-bench/lib/workspace.mjs");
	const source=join(tmp,"source"), work=join(tmp,"work"), trusted=join(tmp,"trusted"), replay=join(tmp,"replay");
	mkdirSync(source);
	writeFileSync(join(source,"file"),"baseline");
	const {baseHead}=prepareTaskWorkspace(source,work);
	freezeBaseline(work,trusted);
	const patch=Buffer.from(capturePatch(trusted,baseHead,work));
	assert.equal(patch.length,0);
	restorePatch(trusted,baseHead,patch,replay);
	assert.equal(readFileSync(join(replay,"file"),"utf8"),"baseline");
});
