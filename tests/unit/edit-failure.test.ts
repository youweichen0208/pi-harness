import { expect, it } from "vitest";
import { editFailureCategory } from "../../server/edit-failure.js";
it("classifies explicit SDK edit diagnostics without guessing unknown failures", () => {
	const result = (text: string) => ({ content: [{ type: "text", text }] });
	expect(editFailureCategory(result("oldText must match exactly"))).toBe("exact_match");
	expect(editFailureCategory(result("Edits overlap in the same file"))).toBe("overlap");
	expect(editFailureCategory(result("Permission denied"))).toBe("other");
	expect(editFailureCategory(undefined)).toBe("other");
});
