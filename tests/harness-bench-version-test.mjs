import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fingerprints, checkBuild, seal, verifySeal } from "../evals/harness-bench/lib/provenance.mjs";

test("uncommitted worktree, compiled server and scoring changes have independent identities", t => {
	const dir = mkdtempSync(join(tmpdir(),"wave-inputs-"));
	t.after(() => rmSync(dir,{ recursive:true,force:true }));
	const file = key => join(dir,key);
	for (const name of ["src","dist","evaluator"]) {
		mkdirSync(file(name));
		writeFileSync(file(name+"/a"),"hello");
	}
	const current = () => fingerprints({ sourceHash:[file("src")], productHash:[file("dist")], scorerHash:[file("evaluator")] });
	const first = current();
	writeFileSync(file("src/a"),"uncommitted change");
	const after = current();
	assert.notEqual(first.sourceHash,after.sourceHash);
	assert.equal(first.productHash,after.productHash);
	assert.throws(() => checkBuild(first,after), /sourceHash/);
	writeFileSync(file("dist/a"),"compiled");
	assert.throws(() => checkBuild(after,current()), /productHash/);
	assert.doesNotThrow(() => checkBuild(current(),current()));
});
test("manifest includes only serializable frozen settings and cannot change on resume", () => {
	const saved = JSON.parse(JSON.stringify(seal({ id:"test", budget:3, args:{max: undefined} })));
	assert.doesNotThrow(()=>verifySeal(saved));
	assert.throws(()=>verifySeal({...saved,budget:17}),/manifest/i);
	assert.throws(()=>verifySeal({}),/manifest/i);
});
test("image preparation pins the exact index before a mutable tag can be replaced", async () => {
	const { pinImage } = await import("../evals/harness-bench/lib/provenance.mjs");
	const id = "sha256:" + "a".repeat(64);
	const refs = new Map([["pi-bench:wave1", id]]);
	const run = (command, args) => {
		assert.equal(command, "docker");
		assert.equal(args[0], "tag");
		assert.equal(args[1], id);
		refs.set(args[2], args[1]);
	};
	const tag = pinImage(id, run);
	refs.set("pi-bench:wave1", "sha256:" + "b".repeat(64));
	assert.equal(refs.get(tag), id);
	assert.throws(() => pinImage("latest", run), /digest/);
});
