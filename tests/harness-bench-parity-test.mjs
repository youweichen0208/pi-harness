import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareProfiles, parity } from "../evals/harness-bench/lib/parity.mjs";

test("a disabled component still fails parity when inactive but registered", () => {
	const clean = { tools: [], system: "x", registered: [], skills: 0, contextFiles: 0 };
	const rows = { N: clean, C: { ...clean, registered: ["task"] }, product: clean };
	assert.ok(compareProfiles(rows).errors.some(m => m.includes("C") && m.includes("task")));
});

test("local official Pi, observed workbench and product send identical tool schemas and system prompts", { timeout: 90000 }, async t => {
	const out = await mkdtemp(join(tmpdir(), "pi-native-parity-"));
	t.after(() => rm(out, { recursive: true, force: true }));
	const [result] = await parity({ out, docker: false, models: ["fixture"] });
	assert.deepEqual(result.errors, []);
	for (const key of ["systemHash", "toolsHash"]) {
		assert.equal(result.hashes.N[key], result.hashes.C[key]);
		assert.equal(result.hashes.N[key], result.hashes.product[key]);
	}
});
