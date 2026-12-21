import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { taskSpec, gradeInputs, solution } from "../evals/harness-bench/lib/catalog.mjs";
import { variantsFor } from "../evals/harness-bench/lib/calibrate.mjs";
import { fingerprint } from "../evals/harness-bench/lib/evidence.mjs";
import { grade, replayInputs } from "../evals/harness-bench/lib/grading.mjs";

for (const task of ["B1", "B3", "B4"]) {
	test(task + " preserves the original hidden checks for archive replay", () => {
		const spec = taskSpec(task);
		const previous = fileURLToPath(new URL("../evals/harness-bench/versions/v1/" + task + "/grader", import.meta.url));
		assert.equal(replayInputs(spec, { verifierHash: fingerprint(previous) }).verifier, previous);
		assert.equal(replayInputs(spec, { verifierHash: fingerprint(spec.verifier) }).verifier, spec.verifier);
		assert.throws(() => replayInputs(spec, { verifierHash: "unknown" }));
	});
	test(task + " calibrates a fourth negative control", () => {
		assert.ok(variantsFor(task, 1).includes("mutant4"));
		assert.notDeepEqual(solution(taskSpec(task), "mutant4"), solution(taskSpec(task)));
	});
}

// Only run these trusted fixtures inside the normal offline scoring sandbox.
if (process.argv.includes("--docker")) {
	test("B4 allows either hook order for two free slots, enforces FIFO for waiters", async () => {
		const spec = taskSpec("B4");
		const dir = mkdtempSync(join(tmpdir(), "pi-b4-review-"));
		const workspace = join(dir, "work");
		try {
			gradeInputs(spec, workspace, "reference");
			const path = join(workspace, "lib/concurrency.js");
			const before = readFileSync(path, "utf8");
			const changed = before.replace("slot = true", "slot = true\n\t\t\t\tif (request.params.id === '1') return setTimeout(done, 25)");
			assert.notEqual(changed, before);
			writeFileSync(path, changed);
			const params = { workspace, image: spec.image, quota: { cpus:2, memory:"1g", pids:256, tmp:"1g" } };
			const old = await grade({ ...params, verifier: join(spec.dir, "../../versions/v1/B4/grader") });
			assert.deepEqual(old.checks.filter(x => !x.ok).map(x => x.name), ["fifo_and_overflow"]);
			const now = await grade({ ...params, verifier: spec.verifier });
			assert.ok(now.ok, JSON.stringify(now.checks.filter(x => !x.ok)));
		} finally { rmSync(dir, { recursive:true, force:true }); }
	});
}
