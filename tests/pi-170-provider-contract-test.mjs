/** Native payload contracts: stop at onPayload, before any network request. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { scrubHostEnv } from "./lib/test-env.mjs";
scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi170-provider-"));
const apiRoot = new URL("./api/", import.meta.resolve("@earendil-works/pi-ai"));
try {
	const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: join(root, "models.json") });
	async function payload(provider, id, reasoning, messages = [{ role: "user", content: "Fixture request", timestamp: 1 }]) {
		const model = runtime.getModel(provider, id); assert(model);
		const api = await import(new URL(`${model.api}.js`, apiRoot));
		let captured;
		const stream = api.streamSimple(model, { messages }, {
			apiKey: "fixture", reasoning, maxRetries: 0,
			env: { AWS_REGION: "us-east-1", AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture" },
			onPayload(value) { captured = structuredClone(value); throw new Error("FIXTURE_STOP_BEFORE_NETWORK"); },
			fetch() { throw new Error("UNEXPECTED_NETWORK"); },
		});
		const result = await stream.result();
		assert(captured, result.errorMessage);
		assert.match(result.errorMessage, /FIXTURE_STOP_BEFORE_NETWORK/);
		return captured;
	}
	for (const id of ["global.moonshotai.kimi-k3.1", "global.zai.glm-5.3"]) {
		const low = await payload("amazon-bedrock", id, "low");
		const high = await payload("amazon-bedrock", id, "high");
		assert.notDeepEqual(low.additionalModelRequestFields, high.additionalModelRequestFields);
	}
	const low = await payload("github-copilot", "claude-sonnet-5.5", "low");
	const high = await payload("github-copilot", "claude-sonnet-5.5", "high");
	assert.deepEqual(low.system, high.system);
	assert.deepEqual(low.thinking, high.thinking);
	assert.deepEqual(low.output_config, high.output_config);
	assert.notDeepEqual(low.messages, high.messages);
	const initial = { role: "system", content: "Fixture", toolsAdded: [{ name: "first", description: "First", parameters: { type: "object", properties: {} } }], timestamp: 1 };
	const before = await payload("github-copilot", "claude-sonnet-5.5", "low", [initial, { role: "user", content: "Fixture", timestamp: 2 }]);
	const after = await payload("github-copilot", "claude-sonnet-5.5", "low", [initial, { role: "user", content: "Fixture", timestamp: 2 }, { role: "system", content: "", toolsAdded: [{ name: "second", description: "Second", parameters: { type: "object", properties: {} } }], timestamp: 3 }, { role: "user", content: "Continue", timestamp: 4 }]);
	assert.deepEqual(before.tools, after.tools, "tool changes retain the cached request-level tool prefix");
	assert(JSON.stringify(after.messages).includes("tool_addition"));
	assert(runtime.getModel("qwen-token-plan-individual-cn", "qwen4-max"));
	assert(!runtime.getModel("qwen-token-plan-individual-cn", "qwen4-max-preview"));
	console.log("PASS native Bedrock thinking, Copilot stable cached prefix and Qwen catalog");
} finally { rmSync(root, { recursive: true, force: true }); }
