import { expect, test } from "vitest";
import { leadingSkill, skillAwarePreview, queuedMessagePreview } from "../../web/src/skill-block.js";

test("summarizes a native skill draft with its original arguments", () => {
	expect(leadingSkill("/skill:demo 帮我\n做 X")).toEqual({ name: "demo", args: "帮我\n做 X" });
	expect(skillAwarePreview("/skill:demo 帮我\n做 X")).toBe("skill:demo · 帮我 做 X");
	expect(queuedMessagePreview("/skill:demo")).toBe("skill:demo");
});

test("keeps authored prose and literal XML visible", () => {
	expect(queuedMessagePreview("先看 /skill:demo\n再验证")).toBe("先看 /skill:demo\n再验证");
	expect(skillAwarePreview("  hello   world  ")).toBe("hello world");
	const xml = '<skill name="example" location="demo">\nquoted text\n</skill>';
	expect(queuedMessagePreview(xml)).toBe(xml);
});
