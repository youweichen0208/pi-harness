import { cpSync, existsSync, mkdirSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	createCodemodeExtension,
	createMcpExtension,
	createToolSearchExtension,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { writeProfile } from "../../../tests/lib/pi-profile.mjs";

function toolDetail(result) {
	if (!result) return "";
	const content = result.content ?? [];
	const text = Array.isArray(content)
		? content.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("\n")
		: typeof content === "string" ? content : "";
	return text.slice(0, 300);
}

/**
 * Group A: Official Pi v1.10.0 SDK baseline.
 * Identical Pi built-in extensions (codemode/tool-search/mcp) and default 4 core tools
 * (read/bash/edit/write), WITHOUT harness-plan, harness-subagents, or harness-tasks.
 */
export async function runNativeArm({
	cwd,
	promptText,
	relay,
	modelConfig,
	thinkingLevel = "medium",
	timeoutMs = 10 * 60 * 1000,
	trace,
	artifactDir,
}) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "pi-bench-native-")));
	const home = join(root, "home");
	const agentDir = join(home, ".pi", "agent");
	const sessionDir = join(root, "sessions");
	mkdirSync(sessionDir, { recursive: true, mode: 0o700 });

	const models = {
		providers: {
			eval: {
				api: modelConfig.api,
				baseUrl: relay.baseUrl,
				apiKey: relay.leaseToken,
				models: [modelConfig.entry],
			},
		},
	};
	writeProfile(agentDir, models, {
		defaultProvider: "eval",
		defaultModel: modelConfig.entry.id,
		retry: { enabled: true, maxRetries: 2 },
	});

	let runtime, off, timer, error;
	const activeTools = new Map();
	const startedAt = Date.now();
	trace.record("run_start", { arm: "native-pi", model: modelConfig.entry.id, thinkingLevel });

	try {
		const modelRuntime = await ModelRuntime.create({
			modelsPath: join(agentDir, "models.json"),
			authPath: join(agentDir, "auth.json"),
			allowModelNetwork: false,
		});
		const model = modelRuntime.getModel("eval", modelConfig.entry.id);
		if (!model) throw Error(`Native Pi baseline could not resolve eval/${modelConfig.entry.id}`);
		const sessionManager = SessionManager.create(cwd, sessionDir);

		runtime = await createAgentSessionRuntime(async ({ sessionManager: sm, sessionStartEvent }) => {
			const services = await createAgentSessionServices({
				cwd,
				agentDir,
				modelRuntime,
				resourceLoaderOptions: {
					noExtensions: true,
					noSkills: true,
					noThemes: true,
					noContextFiles: true,
					noPromptTemplates: true,
					extensionFactories: [
						{ name: "codemode", factory: createCodemodeExtension(), builtin: true, replaceable: true },
						{ name: "tool-search", factory: createToolSearchExtension(), builtin: true, replaceable: true },
						{ name: "mcp", factory: createMcpExtension(), builtin: true, replaceable: true },
					],
				},
			});
			const result = await createAgentSessionFromServices({
				services,
				sessionManager: sm,
				sessionStartEvent,
				model,
				thinkingLevel,
			});
			return { ...result, services, diagnostics: [] };
		}, { cwd, agentDir, sessionManager });

		await runtime.session.bindExtensions({
			mode: "rpc",
			onError: failure => trace.record("extension_error", { message: String(failure?.error ?? failure).slice(0, 300) }),
		});

		trace.record("session_ready", {
			sessionId: runtime.session.sessionId,
			activeTools: runtime.session.getActiveToolNames(),
		});

		off = runtime.session.subscribe(event => {
			if (event.type === "turn_start") {
				trace.record("turn_start", {});
			} else if (event.type === "turn_end") {
				trace.record("turn_end", { toolResults: event.toolResults?.length ?? 0 });
			} else if (event.type === "tool_execution_start") {
				activeTools.set(event.toolCallId, Date.now());
				trace.record("tool_start", { toolCallId: event.toolCallId, toolName: event.toolName });
			} else if (event.type === "tool_execution_end") {
				const start = activeTools.get(event.toolCallId);
				activeTools.delete(event.toolCallId);
				trace.record("tool_end", {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					isError: !!event.isError,
					durationMs: start ? Date.now() - start : undefined,
					detail: event.isError ? toolDetail(event.result) : undefined,
				});
			} else if (event.type === "message_end" && event.message?.role === "assistant" && event.message.stopReason === "error") {
				trace.record("assistant_error", { message: String(event.message.errorMessage || "assistant error").slice(0, 300) });
			}
		});

		const abortOnTimeout = () => {
			error = Error(`native-pi timed out after ${timeoutMs}ms`);
			void runtime?.session?.abort().catch(() => {});
		};
		timer = setTimeout(abortOnTimeout, timeoutMs);
		timer.unref();

		await runtime.session.prompt(promptText, { expandPromptTemplates: false });
		if (relay.refusal) throw Error(relay.refusal.message);
		if (relay.exhausted && !error) throw Error("Evaluation budget exhausted during native-pi run");
		if (error) throw error;

		const lastAssistant = runtime.session.messages.findLast(m => m.role === "assistant");
		if (lastAssistant?.stopReason === "error") {
			throw Error(lastAssistant.errorMessage || "Native Pi ended with error");
		}
	} catch (caught) {
		error = caught;
		trace.record("run_error", { message: caught instanceof Error ? caught.message : String(caught) });
	} finally {
		clearTimeout(timer);
		off?.();
		const sessionFile = runtime?.session?.sessionFile;
		try { await runtime?.dispose(); } catch {}
		if (sessionFile && existsSync(sessionFile)) {
			mkdirSync(artifactDir, { recursive: true });
			cpSync(sessionFile, join(artifactDir, "session.jsonl"));
		}
		await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
	}

	const wallMs = Date.now() - startedAt;
	trace.record("run_end", { wallMs, ok: !error });
	return { wallMs, error, subagents: [], jobs: [], planText: undefined };
}
