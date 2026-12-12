import { expect, test } from "vitest";
import { leadingSkill, skillAwarePreview, queuedMessagePreview } from "../../web/src/skill-block.js";
import { nativeEntryMessage, skillUserDraft } from "../../server/omp/native-messages.js";

const native = { role: "custom", customType: "skill-prompt", attribution: "user", content: "expanded instructions" };

test("restores the authored invocation from a native session entry", () => {
	const details = { name: "demo", args: "inspect", prompt: "Please /skill:demo inspect" };
	const message = nativeEntryMessage({ type: "custom_message", ...native, details });
	expect(skillUserDraft(message)).toBe(details.prompt);
});

test("prefers the native queue caption and falls back to the skill and arguments", () => {
	const details = { name: "demo", args: "inspect", __queueChipText: "/skill:demo inspect this" };
	expect(skillUserDraft({ ...native, details })).toBe(details.__queueChipText);
	expect(skillUserDraft({ ...native, details: { name: "demo", args: "inspect" } })).toBe("/skill:demo inspect");
});

test("does not present an automatically loaded skill as user-authored", () => {
	expect(skillUserDraft({ ...native, attribution: "agent", details: { name: "demo" } })).toBeUndefined();
});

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
