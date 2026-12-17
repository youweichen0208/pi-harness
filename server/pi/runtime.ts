import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices,
	createMcpExtension, SessionManager, ModelRuntime, type AgentSession, type AgentSessionRuntime,
} from "@earendil-works/pi-coding-agent";
import { ExtensionUI } from "./extension-ui.js";
import { SessionEvents } from "./events.js";
import { describeError, type PiEvent, type Selection, type WorkerAction, type WorkerBoot } from "./ipc.js";
import { fingerprint, guardedSession, piPath, readSession, sameFingerprint, saveBranch, watchSession } from "./session-file.js";

export type HostCall = (name: string, args: unknown) => Promise<unknown>;
type Send = (event: PiEvent) => void;
type Level = AgentSession["thinkingLevel"];

function thinking(session: AgentSession, value: string) {
	const level = session.getAvailableThinkingLevels().find(candidate => candidate === value);
	if (!level) throw Error("Unsupported thinking level");
	session.setThinkingLevel(level);
}

function selected(models: ModelRuntime, value: Selection) {
	const model = models.getModel(value.provider, value.modelId);
	if (!model) throw Error("Selected model is unavailable");
	return model;
}

export class SessionRuntime {
	private runtime!: AgentSessionRuntime;
	private events!: SessionEvents;
	private ui?: ExtensionUI;
	private guard!: ReturnType<typeof guardedSession>;
	private unwatch?: () => void;
	private closing = false;
	private changed = false;

	constructor(private boot: WorkerBoot, private send: Send, private host: HostCall) {}

	private conflict() {
		if (this.changed) return;
		this.changed = true;
		this.send({ type: "external_change", busy: !this.events?.idle });
		this.events?.publish();
	}

	async start() {
		const { cwd, agentDir, dir, file, id, expected, model, dataDir } = this.boot;
		if (this.boot.entry !== "chat") throw Error("Restricted assistants are not available in this preview");
		piPath(agentDir, dataDir);
		piPath(dir, dataDir);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (file) {
			readSession(file, cwd, id, dir);
			if (!sameFingerprint(expected, fingerprint(file))) throw Error("Pi session changed before opening");
		}
		const manager = file ? SessionManager.open(file, dir) : SessionManager.create(cwd, dir, { id });
		if (manager.getSessionId() !== id || (!file && fingerprint(manager.getSessionFile()!))) throw Error("Session identity changed");
		this.runtime = await createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
			this.guard = guardedSession(sessionManager, () => this.conflict());
			const modelRuntime = await ModelRuntime.create({
				modelsPath: piPath(join(agentDir, "models.json"), dataDir),
				authPath: piPath(join(agentDir, "auth.json"), dataDir),
				allowModelNetwork: false,
			});
			const services = await createAgentSessionServices({
				cwd, agentDir, modelRuntime,
				resourceLoaderOptions: {
					// The SDK provides the factory. Only its CLI registers it automatically.
					extensionFactories: [{ name: "mcp", factory: createMcpExtension(), builtin: true, replaceable: true }],
				},
			});
			const result = await createAgentSessionFromServices({
				services, sessionStartEvent, sessionManager: this.guard.manager,
				model: model ? selected(modelRuntime, model) : undefined,
				thinkingLevel: model?.thinkingLevel as Level | undefined,
			});
			return { ...result, services, diagnostics: services.diagnostics };
		}, { cwd, agentDir, sessionManager: manager });
		this.runtime.setBeforeSessionInvalidate(() => this.detach());
		this.runtime.setRebindSession(session => this.bind(session));
		await this.bind(this.runtime.session);
		return this.events.snapshot(true, true);
	}

	private async bind(session: AgentSession) {
		this.changed = false;
		this.events = new SessionEvents(session, this.guard, this.send);
		this.unwatch = watchSession(session.sessionFile!, () => {
			if (this.guard.changed()) this.conflict();
		});
		this.ui = new ExtensionUI(session.sessionId, frame => this.send({ type: "ui", frame }));
		await session.bindExtensions({
			mode: "rpc", uiContext: this.ui.context(session.extensionRunner.getUIContext()),
			onError: failure => this.send({ type: "error", message: describeError(failure.error) }),
		});
	}

	private detach() {
		this.ui?.dispose();
		this.unwatch?.();
		this.events?.dispose();
	}

	private prompt(action: Extract<WorkerAction, { kind: "prompt" }>) {
		// Admission is reported by the SDK after command handling or auth
		// validation. The provider may keep streaming long after this reply.
		return new Promise<string>((resolve, reject) => {
			let admitted = false;
			const admit = (result: string) => {
				admitted = true;
				this.events.publish();
				resolve(result);
			};
			const session = this.runtime.session;
			void this.events.admitting(() => session.prompt(action.text, {
				images: action.images, streamingBehavior: action.mode, preflightResult: admit,
			})).then(() => {
				if (!admitted) admit("handled");
			}, error => {
				if (!admitted) reject(error);
				else this.send({ type: "error", message: describeError(error) });
			});
		});
	}

	private async abort() {
		const s = this.runtime?.session;
		if (!s) return;
		this.ui?.dispose();
		s.abortBash();
		s.abortCompaction();
		s.abortBranchSummary();
		s.abortRetry();
		await s.abort();
	}

	async action(action: WorkerAction): Promise<unknown> {
		if (this.closing) throw Error("Pi worker is closing");
		const s = this.runtime.session;
		if (action.kind === "dialog") return this.ui?.answer(action.id, action.response);
		if (action.kind === "abort") return this.abort();
		if (action.kind === "systemPrompt") return s.systemPrompt;
		if (action.kind === "state") return this.events.snapshot(true, true);
		if (action.kind === "fork") return saveBranch(s.sessionManager, action.id, action.target, action.position);
		if (action.kind === "clearQueue") {
			const result = s.clearQueue();
			this.events.publish();
			return result;
		}
		if (this.guard.changed()) this.conflict();
		if (action.kind === "checkFile") return this.changed;
		if (this.changed) throw Error("Pi session changed externally. Reload or save a separate branch first.");
		if (action.kind === "prompt") return this.prompt(action);
		if (!this.events.idle) throw Error("Pi session is busy");
		return this.events.admitting(async () => {
			switch (action.kind) {
				case "name":
					s.setSessionName(action.name);
					break;
				case "cycleModel":
					return !!await s.cycleModel();
				case "cycleThinking":
					return !!s.cycleThinkingLevel();
				case "model":
					await s.setModel(selected(s.modelRuntime, action.model));
					if (action.model.thinkingLevel) thinking(s, action.model.thinkingLevel);
					break;
				case "thinking":
					thinking(s, action.level);
					break;
				case "settings":
					if (action.autoCompaction !== undefined) s.setAutoCompactionEnabled(action.autoCompaction);
					if (action.autoRetry !== undefined) s.setAutoRetryEnabled(action.autoRetry);
					if (action.steeringMode) s.setSteeringMode(action.steeringMode);
					if (action.followUpMode) s.setFollowUpMode(action.followUpMode);
					if (action.cacheWarming) s.setCacheWarmingMode(action.cacheWarming);
					await s.settingsManager.flush();
					break;
				case "bash": {
					const tool = { toolCallId: randomUUID(), toolName: "user_bash", startedAt: Date.now() };
					this.send({ type: "tool_status", ...tool, running: true, isError: false, argumentsText: JSON.stringify({ command: action.command }) });
					this.events.publish();
					let exitCode: number | undefined;
					try {
						const result = await s.executeBash(action.command, undefined, { id: tool.toolCallId, excludeFromContext: action.excludeFromContext });
						exitCode = result.exitCode;
					} finally {
						const completedAt = Date.now();
						this.send({ type: "tool_status", ...tool, running: false, exitCode, isError: exitCode !== 0,
							completedAt, durationMs: completedAt - tool.startedAt });
					}
					break;
				}
				case "compact":
					this.events.publish();
					return s.compact(action.instructions);
				case "navigate": {
					if (!s.sessionManager.getEntry(action.target)) throw Error("Unknown Pi session entry");
					const result = await s.navigateTree(action.target, {
						summarize: action.summarize, customInstructions: action.instructions,
					});
					if (!result.cancelled && !result.aborted) s.sessionManager.appendCustomEntry("harness:branch", { target: action.target });
					return { text: result.editorText, cancelled: result.aborted || result.cancelled };
				}
				case "label":
					if (!s.sessionManager.getEntry(action.target)) throw Error("Unknown Pi session entry");
					s.sessionManager.appendLabelChange(action.target, action.label);
					break;
				case "export":
					return action.format === "html" ? s.exportToHtml(action.outputPath) : s.exportToJsonl(action.outputPath);
				case "reload":
					await s.reload();
					return this.events.snapshot(true, true);
				default: throw Error("Unsupported Pi worker request");
			}
		});
	}

	async dispose() {
		this.closing = true;
		try { await this.abort(); }
		finally {
			this.detach();
			await this.runtime?.dispose();
		}
	}
}
