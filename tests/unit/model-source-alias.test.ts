import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { registerSourceAliases } from "../../server/model-source-alias.js";

it("does not lend alias admission to an unauthenticated model from a stale availability snapshot", async () => {
	const root = mkdtempSync(join(tmpdir(), "pi-alias-stale-"));
	try {
		const modelsPath = join(root, "models.json");
		writeFileSync(modelsPath, JSON.stringify({ providers: { native: { api: "anthropic-messages", baseUrl: "https://api.anthropic.com", models: ["target", "unrelated"].map(id => ({ id, contextWindow: 32768, maxTokens: 4096, input: ["text"] })) } } }));
		const runtime = await ModelRuntime.create({ modelsPath, authPath: join(root, "auth.json"), allowModelNetwork: false });
		expect(runtime.hasConfiguredAuth("native")).toBe(false);
		const unrelated = runtime.getModel("native", "unrelated")!;
		const target = { ...runtime.getModel("native", "target")!, provider: "imported" };
		const snapshot = vi.spyOn(runtime, "getAvailableSnapshot").mockReturnValue([unrelated]);
		try { registerSourceAliases(runtime, [{ provider: "native", target }]); } finally { snapshot.mockRestore(); }
		await runtime.refresh({ allowNetwork: false });
		const available = (await runtime.getAvailable()).filter(model => model.provider === "native").map(model => model.id);
		expect(available).toEqual(["target"]);
	} finally { rmSync(root, { recursive: true, force: true }); }
});
