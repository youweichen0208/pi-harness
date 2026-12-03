import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDocumentSettings, updateDocumentSettings } from "../../server/document-extension-settings.js";

const folders: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function settingsFile() {
	const folder = mkdtempSync(join(tmpdir(), "document-settings-"));
	folders.push(folder); vi.stubEnv("PI_WEB_DATA_DIR", folder);
	return join(folder, "document-extensions.json");
}
describe("document extension settings", () => {
	it("defaults to lazy enabled and observes external disables while retaining other settings", () => {
		const file = settingsFile();
		expect(getDocumentSettings()).toEqual({ backgroundEnabled: true, desktopDefaultEnabled: true, browserGlobalEnabled: true });
		writeFileSync(file, JSON.stringify({ pdfEnabled: false, okfEnabled: true, databaseEnabled: false, futureOption: "keep" }));
		expect(getDocumentSettings().backgroundEnabled).toBe(true);
		updateDocumentSettings({ backgroundEnabled: false });
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ backgroundEnabled: false, desktopDefaultEnabled: true, browserGlobalEnabled: true, futureOption: "keep" });
		updateDocumentSettings({ browserGlobalEnabled: false });
		expect(getDocumentSettings()).toEqual({ backgroundEnabled: false, desktopDefaultEnabled: true, browserGlobalEnabled: false });
		updateDocumentSettings({ backgroundEnabled: true });
		expect(getDocumentSettings().browserGlobalEnabled).toBe(false);
		expect(JSON.parse(readFileSync(file, "utf8")).futureOption).toBe("keep");
	});
	it("does not enable features or replace configuration when a saved file is invalid", () => {
		const file = settingsFile();
		writeFileSync(file, "broken");
		expect(() => getDocumentSettings()).toThrow(/document-extensions/);
		expect(() => updateDocumentSettings({ backgroundEnabled: true })).toThrow();
		expect(readFileSync(file, "utf8")).toBe("broken");
		writeFileSync(file, JSON.stringify({ backgroundEnabled: "invalid" }));
		expect(() => getDocumentSettings()).toThrow(/boolean/);
		writeFileSync(file, JSON.stringify({ browserGlobalEnabled: "invalid" }));
		expect(() => getDocumentSettings()).toThrow(/browserGlobalEnabled must be a boolean/);
	});
});

it("persists user task lifetimes including explicit persistent permission", () => {
	settingsFile();
	updateDocumentSettings({ backgroundMaxSeconds: 3600 });
	expect(getDocumentSettings().backgroundMaxSeconds).toBe(3600);
	updateDocumentSettings({ backgroundMaxSeconds: 0 });
	expect(getDocumentSettings().backgroundMaxSeconds).toBe(0);
	for (const value of [-1, 604801, 1.5, Infinity]) expect(() => updateDocumentSettings({ backgroundMaxSeconds: value })).toThrow();
	expect(getDocumentSettings().backgroundMaxSeconds).toBe(0);
});
