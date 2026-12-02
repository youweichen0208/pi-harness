import { loadHarnessMcpConfig } from "./native-mcp-config.js";
import { cacheWarmingSettings } from "./cache-warming.js";
import { withContextPolicy } from "./context-policy.js";
import type { BuiltinExtensionId } from "./protocol.js";
import { SettingsManager, createCodemodeExtension, createMcpExtension, createToolSearchExtension, type InlineExtension, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

const runOverrides = new WeakMap<SettingsManager, { compaction?: { enabled: boolean }; retry?: { enabled: boolean } }>();
export function setConversationRunSettings(settings: SettingsManager, values: { autoCompaction?: boolean; autoRetry?: boolean }) {
	const overrides = { ...runOverrides.get(settings), ...(typeof values.autoCompaction === "boolean" ? { compaction: { enabled: values.autoCompaction } } : {}), ...(typeof values.autoRetry === "boolean" ? { retry: { enabled: values.autoRetry } } : {}) };
	runOverrides.set(settings, overrides);
}

/** A native manager with conversation-local overrides; native writes stay native. */
export function conversationSettings(cwd: string, agentDir: string): SettingsManager {
	const settings = withContextPolicy(cacheWarmingSettings(SettingsManager.create(cwd, agentDir)));
	const getCompactionEnabled = settings.getCompactionEnabled.bind(settings);
	const getRetryEnabled = settings.getRetryEnabled.bind(settings);
	const getDefaultTools = settings.getDefaultTools.bind(settings);
	const defaultTools = SettingsManager.inMemory({ defaultTools: ["+codemode", "+tool_search"] }).getDefaultTools()!;
	settings.getCompactionEnabled = () => runOverrides.get(settings)?.compaction?.enabled ?? getCompactionEnabled();
	settings.getRetryEnabled = () => runOverrides.get(settings)?.retry?.enabled ?? getRetryEnabled();
	settings.getDefaultTools = () => [...(getDefaultTools() ?? defaultTools)];
	return settings;
}

function harnessMcpExtension(): ExtensionFactory {
	return createMcpExtension({ loadConfig: ctx => loadHarnessMcpConfig(ctx.cwd, ctx.isProjectTrusted()) });
}

/** Shared by resource loading and the built-in extension inventory. */
export const nativeExtensionRegistry = [
	{ name: "codemode", builtin: true, replaceable: true, factory: createCodemodeExtension },
	{ name: "tool-search", builtin: true, replaceable: true, factory: createToolSearchExtension },
	{ name: "mcp", builtin: true, replaceable: true, factory: harnessMcpExtension },
] satisfies { name: BuiltinExtensionId; builtin?: boolean; replaceable: boolean; factory: () => ExtensionFactory }[];

/** Same native extensions as the Pi CLI; activation follows the user's settings. */
export function nativeToolExtensions(): InlineExtension[] {
	return nativeExtensionRegistry.map(extension => ({ ...extension, factory: extension.factory() }));
}

/** Stable settings aliases for the SDK's named inline extension paths. */
export function nativeExtensionPath(path: string): string {
	return /^builtin:(mcp|tool-search|codemode)$/.test(path) ? `<inline:${path.slice(8)}>` : path;
}
