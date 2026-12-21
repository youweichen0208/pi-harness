import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runtimeProfile } from "../dist/server/pi/runtime-profile.js";
import { createBuildProfile } from "../evals/harness-bench/lib/build-profile.mjs";

test("the native product has no workflow switches and historical profiles stay reproducible", t => {
	const dir = mkdtempSync(join(tmpdir(), "bench-profiles-"));
	t.after(() => rmSync(dir, { force: true, recursive: true }));
	assert.deepEqual(runtimeProfile, {});
	for (const [arm, bits] of Object.entries({ C: "00000", H000: "00011", H111: "11111", H010: "01011", H101: "10111", "C+Ask": "00010", "C+Todo": "00001" })) {
		const p = createBuildProfile(arm, dir);
		assert.equal([p.plan, p.subagents, p.background, p.ask, p.todo].map(Number).join(""), bits);
	}
	assert.throws(() => createBuildProfile("invalid", dir));
});
