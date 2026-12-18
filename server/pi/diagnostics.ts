import { basename, dirname } from "node:path";
import type {
	AgentSession, AgentSessionRuntimeDiagnostic, AgentSessionServices, ExtensionError, ResourceDiagnostic, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { describeError } from "./ipc.js";

export interface DiagnosticEntry {
	path: string;
	message: string;
}

function shortPath(path?: string, fallback = "resource") {
	if (!path) return fallback;
	const base = basename(path);
	if (base.toLowerCase() === "skill.md") {
		const parent = basename(dirname(path));
		if (parent && parent !== "." && parent !== "/") return `${parent}/${base}`;
	}
	return base || fallback;
}

function formatResourceDiagnostic(kind: string, diagnostic: ResourceDiagnostic): { level: "error" | "warning"; entry: DiagnosticEntry } {
	const level = diagnostic.type === "error" ? "error" : "warning";
	const source = diagnostic.collision
		? `${kind}:${diagnostic.collision.name}`
		: shortPath(diagnostic.path, kind);
	const detail = describeError(diagnostic.message);
	return { level, entry: { path: source, message: detail } };
}

export function collectSettingsDiagnostics(settingsManager: SettingsManager): DiagnosticEntry[] {
	return settingsManager.drainErrors().map(({ scope, path, error }) => {
		const label = path ? shortPath(path, `${scope} settings.json`) : `${scope} settings`;
		return { path: label, message: `Invalid ${scope} settings (${label}): ${describeError(error)}` };
	});
}

function deduplicate(items: AgentSessionRuntimeDiagnostic[]): AgentSessionRuntimeDiagnostic[] {
	const seen = new Set<string>();
	return items.filter(item => {
		const key = `${item.type}\0${item.message}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** Collect all Pi v1.10.0 startup/replacement diagnostics (services, settings,
 * extensions, skills, prompts, themes, and model fallback). */
export function collectRuntimeDiagnostics(
	services: Pick<AgentSessionServices, "diagnostics" | "settingsManager" | "resourceLoader">,
	modelFallbackMessage?: string,
	hasModel = false,
): AgentSessionRuntimeDiagnostic[] {
	const out: AgentSessionRuntimeDiagnostic[] = [];
	for (const diagnostic of services.diagnostics) {
		out.push({ type: diagnostic.type, message: describeError(diagnostic.message) });
	}
	for (const entry of collectSettingsDiagnostics(services.settingsManager)) {
		out.push({ type: "warning", message: entry.message });
	}
	const loader = services.resourceLoader;
	const extensions = loader.getExtensions();
	for (const item of extensions.errors) {
		out.push({ type: "error", message: `Failed to load extension "${shortPath(item.path, "extension")}": ${describeError(item.error)}` });
	}
	for (const item of extensions.warnings ?? []) {
		out.push({ type: "warning", message: `Extension "${shortPath(item.path, "extension")}": ${describeError(item.warning)}` });
	}
	for (const [kind, diagnostics] of [
		["skill", loader.getSkills().diagnostics],
		["prompt", loader.getPrompts().diagnostics],
		["theme", loader.getThemes().diagnostics],
	] as const) {
		for (const diagnostic of diagnostics) {
			const { level, entry } = formatResourceDiagnostic(kind, diagnostic);
			out.push({ type: level, message: `${kind} "${entry.path}": ${entry.message}` });
		}
	}
	if (modelFallbackMessage && hasModel) {
		out.push({ type: "warning", message: describeError(modelFallbackMessage) });
	}
	return deduplicate(out);
}

/** Collect all reload errors and warnings after `session.reload()`. */
export function collectReloadDiagnostics(session: AgentSession): { errors: DiagnosticEntry[]; warnings: DiagnosticEntry[] } {
	const errors: DiagnosticEntry[] = [];
	const warnings: DiagnosticEntry[] = [];
	const loader = session.resourceLoader;
	const extensions = loader.getExtensions();
	for (const item of extensions.errors) {
		errors.push({ path: shortPath(item.path, "extension"), message: describeError(item.error) });
	}
	for (const item of extensions.warnings ?? []) {
		warnings.push({ path: shortPath(item.path, "extension"), message: describeError(item.warning) });
	}
	for (const [kind, diagnostics] of [
		["skill", loader.getSkills().diagnostics],
		["prompt", loader.getPrompts().diagnostics],
		["theme", loader.getThemes().diagnostics],
	] as const) {
		for (const diagnostic of diagnostics) {
			const { level, entry } = formatResourceDiagnostic(kind, diagnostic);
			(level === "error" ? errors : warnings).push(entry);
		}
	}
	for (const entry of collectSettingsDiagnostics(session.settingsManager)) {
		warnings.push(entry);
	}
	const modelsError = session.modelRuntime.getError();
	if (modelsError) {
		warnings.push({ path: "models.json", message: describeError(modelsError) });
	}
	return { errors: errors.slice(0, 32), warnings: warnings.slice(0, 32) };
}

export function formatExtensionError(failure: ExtensionError): string {
	const detail = describeError(failure.error);
	if (failure.event === "command" && failure.extensionPath?.startsWith("command:")) {
		return detail;
	}
	const source = shortPath(failure.extensionPath, "extension");
	const where = failure.event ? `${source} (${failure.event})` : source;
	return `Extension ${where}: ${detail}`;
}

/** Strip ANSI escape sequences from PTY output so startup failures stay readable. */
export function summarizeTerminalOutput(raw: string, maxChars = 1024): string {
	const clean = raw
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b[@-Z\\-_]/g, "")
		.replace(/\r/g, "")
		.split("\n")
		.map(line => line.trim())
		.filter(Boolean)
		.join(" | ");
	if (!clean) return "";
	const tail = clean.length > maxChars ? "…" + clean.slice(-maxChars) : clean;
	return describeError(tail);
}
