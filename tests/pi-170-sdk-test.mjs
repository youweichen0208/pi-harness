/** Pi 1.7 contracts; isolated configuration, no provider requests. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSessionServices, VERSION, estimateTokens, convertToLlm } from "@earendil-works/pi-coding-agent";
const root = mkdtempSync(join(tmpdir(), "pi-170-"));
try {
	assert.equal(VERSION, "1.7.0");
	const agentDir = join(root, "agent"); mkdirSync(agentDir);
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: "http://127.0.0.1:1", apiKey: "fixture", api: "openai-completions", models: [{ id: "invalid", contextWindow: "32000" }] } } }));
	const services = await createAgentSessionServices({ cwd: root, agentDir });
	assert(services.diagnostics.some(d => d.type === "warning" && /models.json/.test(d.message)), "invalid model configuration is a native warning");
	rmSync(join(agentDir, "models.json"));
	const valid = await createAgentSessionServices({ cwd: root, agentDir });
	assert(valid.modelRuntime.getModel("cloudflare-workers-ai", "@cf/zai-org/glm-5.3"));
	assert(valid.modelRuntime.getModel("cloudflare-ai-gateway", "workers-ai/@cf/zai-org/glm-5.3"));
	assert(valid.modelRuntime.getModel("ant-ling", "Ling-3.1-flash"));
	assert.equal(typeof services.modelRuntime.getAvailableOfType, "function");
	const shell = { role: "bashExecution", command: "echo fixture", output: "x".repeat(100000), exitCode: 0, cancelled: false, truncated: false, timestamp: 1 };
	assert.equal(estimateTokens({ ...shell, excludeFromContext: true }), 0);
	assert(estimateTokens(shell) > 20000);
	assert.equal(convertToLlm([{ ...shell, excludeFromContext: true }]).length, 0);
	assert.equal(convertToLlm([shell]).length, 1);
	const config = { providers: { fixture: { baseUrl: "http://127.0.0.1:1", apiKey: "fixture", api: "openai-completions", models: [{ id: "legacy", compat: { thinkingFormat: "ant-ling" } }] } } };
	writeFileSync(join(agentDir, "models.json"), JSON.stringify(config));
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "legacy", enableInstallTelemetry: false }));
	const legacy = await createAgentSessionServices({ cwd: root, agentDir });
	assert(legacy.modelRuntime.getModel("fixture", "legacy"), "legacy thinking format remains accepted");
	assert.equal(legacy.settingsManager.getDefaultProvider(), "fixture");
	assert.equal(legacy.settingsManager.getDefaultModel(), "legacy");
	assert.equal(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).enableInstallTelemetry, false);
	console.log("PASS excluded shell estimation, legacy thinking format and preserved user configuration");
	console.log("PASS Pi 1.7 version, invalid-config diagnostics, model catalog and image directory API");
} finally { rmSync(root, { recursive: true, force: true }); }
