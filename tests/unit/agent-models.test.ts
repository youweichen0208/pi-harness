import { describe, expect, it } from "vitest";
import { resolveModel, modelSpec } from "../../server/pi/extensions/agent-models.js";

const available = [
	{ provider: "anthropic", id: "claude-haiku" },
	{ provider: "anthropic", id: "claude-opus" },
	{ provider: "openrouter", id: "anthropic/claude-haiku" },
	{ provider: "fixture", id: "shared" },
	{ provider: "other", id: "shared" },
];

describe("resolveModel", () => {
	it("matches provider/id exactly, including ids that contain a slash", () => {
		expect(resolveModel("anthropic/claude-opus", available)).toEqual({ model: available[1] });
		expect(resolveModel("openrouter/anthropic/claude-haiku", available)).toEqual({ model: available[2] });
	});

	it("prefers the exact provider/id over a bare id that happens to look the same", () => {
		expect(resolveModel("anthropic/claude-haiku", available)).toEqual({ model: available[0] });
	});

	it("accepts a bare id only when exactly one model has it", () => {
		expect(resolveModel("claude-opus", available)).toEqual({ model: available[1] });
		const ambiguous = resolveModel("shared", available);
		expect(ambiguous).toHaveProperty("error");
		expect((ambiguous as { error: string }).error).toContain("fixture/shared");
		expect((ambiguous as { error: string }).error).toContain("other/shared");
	});

	it("trims the spec and rejects an empty one", () => {
		expect(resolveModel("  anthropic/claude-opus\n", available)).toEqual({ model: available[1] });
		expect(resolveModel("   ", available)).toHaveProperty("error");
	});

	it("lists what is available, current model first and bounded, when nothing matches", () => {
		const many = Array.from({ length: 60 }, (_, i) => ({ provider: "p", id: "m" + i }));
		const result = resolveModel("p/missing", many, many[7]);
		expect(result).toHaveProperty("error");
		const { error } = result as { error: string };
		expect(error).toContain('"p/missing"');
		expect(error.indexOf("p/m7")).toBeLessThan(error.indexOf("p/m0"));
		expect(error).toContain("+20 more");
		expect(error).not.toContain("p/m59");
	});

	it("reports an empty catalogue instead of an empty list", () => {
		expect((resolveModel("a/b", []) as { error: string }).error).toContain("No models are available");
	});

	it("formats the canonical spec", () => {
		expect(modelSpec({ provider: "openrouter", id: "anthropic/claude-haiku" })).toBe("openrouter/anthropic/claude-haiku");
	});
});
