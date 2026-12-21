import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubHostEnv } from "./lib/test-env.mjs";
import { taskSpec, gradeInputs } from "../evals/harness-bench/lib/catalog.mjs";
import { variantsFor } from "../evals/harness-bench/lib/calibrate.mjs";
import { verify } from "../evals/harness-bench/holdouts/V1/grader/verify.mjs";

// Only repository-authored fixtures run here. Never import code submitted by
// models on the host. Their workspaces are graded by the disposable container.
scrubHostEnv();
for(const stage of [1,2,3,4]) {
	test("V1 S"+stage+" detects its own three independent mutations with no test or loader failure",async()=>{
		const spec=taskSpec("V1",stage);
		for(const variant of variantsFor("V1",stage)) {
			const dir=mkdtempSync(join(tmpdir(),"v1-checks-"));
			try {
				const work=join(dir,"work");
				gradeInputs(spec,work,variant);
				const result=await verify(work,{stage,seed:20261220});
				const failures=result.filter(c=>!c.ok);
				assert.equal(result.length,[0,5,9,14,18][stage]);
				assert.equal(result.filter(c=>!c.regression).length,stage===3?5:4);
				assert.ok(result.find(c=>c.name==="repo_tests_pass")?.ok);
				const desc=variant+" "+JSON.stringify(failures);
				if(["reference","alternate"].includes(variant)) assert.deepEqual(failures,[],desc);
				else assert.ok(failures.some(c=>!c.regression),desc);
			} finally { rmSync(dir,{recursive:true,force:true}); }
		}
	});
}
