import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface DocumentExtensionSettings {
	backgroundEnabled: boolean;
	/** User configured lifetime in seconds; zero explicitly permits persistent tasks. */
	backgroundMaxSeconds?: number;
	/** Authorize provisional desktop-control sessions while allowing explicit per-session choices to override it. */
	desktopDefaultEnabled: boolean;
	/** Allow ordinary conversations of the Desktop client to use background browser text and navigation actions. */
	browserGlobalEnabled: boolean;
}

export function documentDataDir(): string {
	return resolve(process.env.PI_WEB_DATA_DIR ?? join(homedir(), ".pi-web"));
}

function readSettings(): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(readFileSync(join(documentDataDir(), "document-extensions.json"), "utf8"));
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
		return value as Record<string, unknown>;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw new Error(`Cannot read document-extensions.json: ${error instanceof Error ? error.message : String(error)}`);
	}
}

function validate(value: Record<string, unknown>): DocumentExtensionSettings {
	const result: DocumentExtensionSettings = { backgroundEnabled: true, desktopDefaultEnabled: true, browserGlobalEnabled: false };
	for (const key of ["backgroundEnabled", "desktopDefaultEnabled", "browserGlobalEnabled"] as const) {
		if (value[key] !== undefined) {
			if (typeof value[key] !== "boolean") throw new Error(`${key} must be a boolean`);
			result[key] = value[key];
		}
	}
	if (value.backgroundMaxSeconds !== undefined) {
		if (typeof value.backgroundMaxSeconds !== "number" || !Number.isSafeInteger(value.backgroundMaxSeconds) || value.backgroundMaxSeconds < 0 || value.backgroundMaxSeconds > 604800) throw new Error("backgroundMaxSeconds must be 0..604800 seconds");
		result.backgroundMaxSeconds = value.backgroundMaxSeconds;
	}
	return result;
}

/** Read on every invocation so already loaded sessions honor a global disable. */
export function getDocumentSettings(): DocumentExtensionSettings {
	return validate(readSettings());
}

export function updateDocumentSettings(patch: Partial<DocumentExtensionSettings>): DocumentExtensionSettings {
	const saved = readSettings();
	const next = validate({ ...saved, ...patch });
	const output: Record<string, unknown> = { ...saved, ...next };
	for (const key of ["pdfEnabled", "pythonPath", "runtimePath", "okfEnabled", "databaseEnabled"]) delete output[key];
	const folder = documentDataDir();
	mkdirSync(folder, { recursive: true });
	const target = join(folder, "document-extensions.json");
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, JSON.stringify(output, null, 2) + "\n", { mode: 0o600, flag: "wx" });
		renameSync(temporary, target);
	} finally { rmSync(temporary, { force: true }); }
	return next;
}
