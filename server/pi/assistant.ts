import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { CredentialSynchronizationError } from "@earendil-works/pi-coding-agent";
import { sharedModels } from "./models.js";
import { piPath } from "./session-file.js";
import type { EntryType, HostOperation } from "./identity.js";
import type { Selection } from "./ipc.js";

export type AssistantEntry = Exclude<EntryType, "chat">;
export interface AssistantBoot {
	instructions: string;
	model: Model<Api>;
}

export function assistantPaths(dataDir: string, entry: AssistantEntry, clientId: string, sessionId: string) {
	if (!["wiki", "ssh", "playground"].includes(entry)) throw Error("Unknown assistant");
	const key = createHash("sha256").update(JSON.stringify([entry === "wiki" ? "library" : clientId, sessionId])).digest("hex");
	const base = piPath(join(dataDir, "pi", "assistants", entry, key), dataDir);
	return { base, home: join(base, "home"), agentDir: join(base, "agent"), dir: join(base, "sessions"), work: join(base, "work") };
}

export function isolateAssistant(dataDir: string, entry: AssistantEntry, clientId: string, sessionId: string) {
	const paths = assistantPaths(dataDir, entry, clientId, sessionId);
	const { home, agentDir, dir, work } = paths;
	const realBase = realpathSync.native(dataDir);
	const tmp = join(home, "tmp");
	for (const path of [home, agentDir, dir, work, tmp]) {
		const target = piPath(path, dataDir);
		mkdirSync(target, { recursive: true, mode: 0o700 });
		if (realpathSync.native(target) !== join(realBase, target.slice(piPath(dataDir).length))) throw Error("Invalid assistant directory");
	}
	// An allowlist avoids inherited provider keys, parent session overrides,
	// shell hooks, agents, proxy credentials and Node preload flags.
	const env: NodeJS.ProcessEnv = {
		HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
		XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, PI_CODING_AGENT_DIR: agentDir,
		PI_CODING_AGENT_SESSION_DIR: dir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1",
	};
	for (const key of ["SystemRoot", "WINDIR", "PATH", "LANG", "LC_ALL", "TZ", "NODE_EXTRA_CA_CERTS"]) {
		if (process.env[key]) env[key] = process.env[key];
	}
	return { ...paths, env };
}

const networkAuthCodes = new Set([
	"ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH",
	"UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
]);

function findSyncError(error: unknown, depth = 0): CredentialSynchronizationError | undefined {
	if (!error || typeof error !== "object" || depth > 4) return undefined;
	if (error instanceof CredentialSynchronizationError) return error;
	const cause = (error as { cause?: unknown }).cause;
	return cause !== undefined ? findSyncError(cause, depth + 1) : undefined;
}

function isNetworkOrTimeoutError(error: unknown, depth = 0): boolean {
	if (!error || typeof error !== "object" || depth > 4) return false;
	const record = error as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
	if (record.name === "TimeoutError") return true;
	if (typeof record.code === "string" && networkAuthCodes.has(record.code)) return true;
	if (record.message === "fetch failed") return true;
	return record.cause !== undefined && isNetworkOrTimeoutError(record.cause, depth + 1);
}

/** Capture the selected model and endpoint on the trusted side. The other
 * end never chooses an auth file, a destination URL, or another provider. */
export async function assistantModel(selection: Selection | undefined, instructions: string) {
	if (!selection) throw Error("Choose a configured model for this assistant");
	const { provider, modelId } = selection;
	const runtime = await sharedModels();
	const selected = runtime.getModel(provider, modelId);
	if (!selected || !runtime.hasConfiguredAuth(provider)) throw Error("Model unavailable. Sign in again in model settings.");
	const { id, name, api, baseUrl, reasoning, input, cost, contextWindow, maxTokens, compat, thinkingLevelMap,
		samplingParams, samplingParamsByThinkingLevel, promptCache, inputLimits } = selected;
	const boot: AssistantBoot = { instructions, model: { provider, id, name, api, baseUrl, reasoning, input, cost,
		contextWindow, maxTokens, compat, thinkingLevelMap, samplingParams, samplingParamsByThinkingLevel, promptCache, inputLimits } };
	const authorize: HostOperation = async (request, who, signal) => {
		if (who.entryType === "chat" || who.model?.provider !== provider || who.model.modelId !== id || request !== provider)
			throw Error("Unauthorized assistant credential request");
		const current = runtime.getModel(provider, id);
		if (!current || current.api !== api || current.baseUrl !== baseUrl) throw Error("Model configuration changed. Reopen the assistant.");
		try {
			const resolved = await runtime.getAuth(current, { signal });
			signal.throwIfAborted();
			if (resolved) {
				const { apiKey, headers, baseUrl: requestUrl } = resolved.auth;
				return { apiKey, headers, baseUrl: requestUrl };
			}
		} catch (error) {
			signal.throwIfAborted();
			// Never echo raw OAuth refresh errors across assistant boundaries: a third-party
			// or malformed refresh error may embed credential material. Classify safely instead.
			const sync = findSyncError(error);
			if (sync) {
				throw Error(`Could not synchronize credentials (${sync.operation}). Retry or sign in again in model settings.`);
			}
			if (isNetworkOrTimeoutError(error)) {
				throw Error("Could not reach the authentication server to refresh credentials. Retry or sign in again in model settings.");
			}
		}
		throw Error("Model credentials expired. Sign in again in model settings.");
	};
	return { boot, authorize };
}

export function applyDelta(live: import("../protocol.js").UiMessage | undefined, event: Extract<import("./ipc.js").PiEvent, { type: "delta" }>) {
	if (!live || live.id !== event.messageId) return live;
	const content = live.content.slice();
	const { contentIndex, delta } = event.delta;
	const block = content[contentIndex];
	if (block?.type === "text") content[contentIndex] = { ...block, text: block.text + delta };
	else if (block?.type === "thinking") {
		const thinking = block.thinking + delta;
		content[contentIndex] = { ...block, thinking, displaySummary: thinking };
	}
	return { ...live, content };
}

export function assistantPrompt(text: string) {
	// A restricted assistant accepts plain model input only, even when the
	// user pasted a shell command or slash command into the composer.
	return /^[!/]/.test(text.trimStart()) ? `User message:\n${text}` : text;
}
