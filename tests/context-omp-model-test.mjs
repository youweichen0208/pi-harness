import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveOmpModel } from "../dev/context-eval/omp-model.mjs";
import { reportConfig } from "../dev/context-eval/config.mjs";

test("resolve one explicit OMP YAML provider without executing credentials or copying them to reports", async t => {
	const dir = await mkdtemp(join(tmpdir(),"omp-eval-settings-"));
	t.after(() => rm(dir,{recursive:true,force:true}));
	const provider = { api:"openai-completions",baseUrl:"https://example.invalid/v1",apiKey:"fixture-secret",models:[{id:"model",contextWindow:65536,maxTokens:8192}] };
	const write = () => writeFile(join(dir,"models.yml"),JSON.stringify({providers:{fixture:provider}}));
	await write(); const before = await readFile(join(dir,"models.yml"),"utf8");
	const selection = {provider:"fixture", id:"model",agentDir:dir};
	const model = await resolveOmpModel(selection,dir); assert.equal(model.apiKey,"fixture-secret");
	assert.equal(model.maxTokens,4096);
	assert(!JSON.stringify(reportConfig({version:1,model,questions:[]})).includes("fixture-secret"));
	assert.equal(await readFile(join(dir,"models.yml"),"utf8"),before);
	await assert.rejects(resolveOmpModel({...selection,id:"missing"},dir));
	provider.apiKey="!external-command"; await write(); await assert.rejects(resolveOmpModel(selection,dir));
});
