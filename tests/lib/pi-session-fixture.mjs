import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { scrubHostEnv } from "./test-env.mjs";
import { scriptedProvider } from "./pi-contract-provider.mjs";
import { writeProfile } from "./pi-profile.mjs";

scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-contract-"));
Object.assign(process.env, { HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: join(root, "agent") });
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
const {
	createAgentSessionRuntime, createAgentSessionFromServices, createAgentSessionServices,
	SessionManager, ModelRuntime,
} = await import("@earendil-works/pi-coding-agent");

const isolated = {
	noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
	disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"],
};
const tool = (name, execute) => ({
	name, label: name, description: name,
	parameters: { type: "object", properties: { action: { type: "string" } } }, execute,
});
const ok = text => ({ content: [{ type: "text", text }] });
const call = (name, input = {}) => ({ name, id: "tool_" + name, input });

async function fixture(t) {
	const work = mkdtempSync(join(root, "test-"));
	const cwd = join(work, "project"), agentDir = join(work, "agent"), sessions = join(work, "sessions");
	mkdirSync(cwd);
	const http = await scriptedProvider();
	t.after(() => http.close());
	writeProfile(agentDir, http.models);
	async function open({ tools, customTools, factories = [], dir = sessions, sessionManager: initialSession, vision = false, credentials, rebind, settings, model: modelOverride } = {}) {
		const runtime = await createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
			const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: join(agentDir, "models.json"),
				...(credentials ? { credentials } : { authPath: join(agentDir, "auth.json") }) });
			const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime,
				...(settings && { settingsManager: settings }),
				resourceLoaderOptions: { ...isolated, extensionFactories: factories } });
			const model = modelOverride ?? (vision ? modelRuntime.getModel("vision", "qwen-4-max") : modelRuntime.getModel("fixture", "fixture-chat"));
			assert(model);
			const result = await createAgentSessionFromServices({ sessionManager, sessionStartEvent, services, model, tools, customTools });
			return { ...result, services, diagnostics: services.diagnostics };
		}, { cwd, agentDir, sessionManager: initialSession ?? SessionManager.create(cwd, dir) });
		t.after(() => runtime.dispose());
		const bind = async session => {
			await session.bindExtensions({});
			rebind?.(session);
		};
		runtime.setRebindSession(bind);
		await bind(runtime.session);
		return runtime;
	}
	return { cwd, agentDir, work, sessions, http, open };
}
export { fixture, ok, tool, call };
