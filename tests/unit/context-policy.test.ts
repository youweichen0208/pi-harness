import { afterEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { conversationSettings } from "../../server/native-tools.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function settings(compaction?: object) {
	const root = mkdtempSync(join(tmpdir(), "context-policy-")); roots.push(root);
	const file = join(root, "settings.json");
	writeFileSync(file, JSON.stringify(compaction ? { compaction } : {}));
	return { manager: conversationSettings(root, root), native: SettingsManager.create(root, root), file };
}
const large = { provider: "fixture", id: "large", contextWindow: 1_000_000 };
it("uses the unmodified SDK compaction defaults across model windows without writing settings", () => {
	const { manager, native, file } = settings();
	for (const contextWindow of [32768, 200000, 1000000]) {
		const model = { ...large, contextWindow };
		expect(manager.getCompactionSettings(model)).toEqual(native.getCompactionSettings(model));
	}
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
	expect(manager.getSettings().compaction).toBeUndefined();
});
it("preserves native explicit settings, model overrides and disabled compaction", () => {
	const { manager, native } = settings({ enabled: false, reserveTokens: 20000, keepRecentTokens: 8000, modelOverrides: { "fixture/large": { reserveTokens: 930000 } } });
	for (const id of ["large", "other"]) {
		const model = { ...large, id };
		expect(manager.getCompactionSettings(model)).toEqual(native.getCompactionSettings(model));
	}
});
