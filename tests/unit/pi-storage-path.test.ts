import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { officialDirectory, piPath } from "../../server/pi/session-file.js";

let home: string, agent: string, cwd: string, legacy: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "pi-storage-"));
	agent = join(home, ".pi", "agent");
	cwd = join(home, "workspace");
	legacy = join(home, ".omp", "agent");
	for (const dir of [agent, legacy, cwd]) mkdirSync(dir, { recursive: true });
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", agent);
	vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", undefined);
	vi.stubEnv("PI_WEB_DATA_DIR", undefined);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true, maxRetries: 8 });
});

it("reserves both default workbench legacy directories without an environment override", () => {
	for (const folder of [".pi-web", ".pi-web-desktop"]) {
		expect(() => piPath(join(home, folder, "omp", "sessions"))).toThrow(/legacy data directory/);
		expect(piPath(join(home, folder, "pi"))).toBe(join(home, folder, "pi"));
	}
	if (process.platform !== "win32") {
		expect(() => piPath("/data/omp-home/agent", "/data/pi-harness")).toThrow(/legacy data directory/);
	}
	expect(piPath(join(cwd, "omp"))).toBe(join(cwd, "omp"));
	expect(() => piPath(join(cwd, "omp"), cwd)).toThrow(/legacy data directory/);
});

it("checks project settings aliases before asking the SDK for the session directory", () => {
	writeFileSync(join(legacy, "settings.json"), JSON.stringify({ sessionDir: "old-sessions" }));
	symlinkSync(legacy, join(cwd, ".pi"), "junction");
	expect(() => officialDirectory(cwd)).toThrow(/legacy data directory/);
});

it("refuses multiply linked settings before an SDK write can affect the old profile", () => {
	const source = join(legacy, "settings.json");
	writeFileSync(source, JSON.stringify({ sessionDir: "old-sessions" }));
	linkSync(source, join(agent, "settings.json"));
	expect(() => officialDirectory(cwd)).toThrow(/linked|legacy data directory/);
});

it("resolves a legitimate link to the official folder and an ordinary custom session path", () => {
	const alias = join(home, "profile");
	symlinkSync(agent, alias, "junction");
	vi.stubEnv("PI_CODING_AGENT_DIR", alias);
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ sessionDir: "project-sessions" }));
	expect(officialDirectory(cwd)).toBe(join(cwd, "project-sessions"));
});
