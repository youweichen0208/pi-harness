import { afterEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationSettings } from "../../server/native-tools.js";
import { contextLimit, enforceContextLimit } from "../../server/context-policy.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function settings(compaction?: object) {
	const root = mkdtempSync(join(tmpdir(), "context-policy-")); roots.push(root);
	const file = join(root, "settings.json");
	writeFileSync(file, JSON.stringify(compaction ? { compaction } : {}));
	return { manager: conversationSettings(root, root), file };
}
const large = { provider: "fixture", id: "large", contextWindow: 1_000_000 };
it("refuses oversized estimates without clipping and supports an explicit operator override", () => {
	expect(() => enforceContextLimit(100000, {})).not.toThrow();
	expect(() => enforceContextLimit(100001, {})).toThrow("request was not sent");
	expect(() => enforceContextLimit(200000, { PI_WEB_CONTEXT_LIMIT: "200000" })).not.toThrow();
	expect(() => enforceContextLimit(200000, { PI_WEB_CONTEXT_LIMIT: "0" })).not.toThrow();
	for (const value of ["bad", "-1", "1.5", ""]) expect(contextLimit({ PI_WEB_CONTEXT_LIMIT: value })).toBe(100000);
});
it("compacts large-window models around 40k without writing native settings", () => {
	const { manager, file } = settings();
	expect(manager.getCompactionSettings(large)).toEqual({ enabled: true, reserveTokens: 960000, keepRecentTokens: 4000 });
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
	expect(manager.getSettings().compaction).toBeUndefined();
});
it("keeps native small-window reserves and explicit per-model and ordinary settings", () => {
	const { manager } = settings({ enabled: false, reserveTokens: 20000, keepRecentTokens: 8000, modelOverrides: { "fixture/large": { reserveTokens: 930000 } } });
	expect(manager.getCompactionSettings(large)).toEqual({ enabled: false, reserveTokens: 930000, keepRecentTokens: 8000 });
	expect(manager.getCompactionSettings({ ...large, id: "other" })).toEqual({ enabled: false, reserveTokens: 20000, keepRecentTokens: 8000 });
	const { manager: defaults } = settings();
	const small = { ...large, contextWindow: 32768 };
	expect(defaults.getCompactionSettings(small).reserveTokens).toBe(16384);
});
