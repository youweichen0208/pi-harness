import { describe, expect, it } from "vitest";
import { identifySkillRead } from "../../server/skill-read.js";
import { homedir } from "node:os";
describe("skill read identification", () => {
	const skills = [{ name: "engineering", filePath: "/project/skills/code/SKILL.md" }];
	it("uses catalog names and normalizes paths", () => {
		expect(identifySkillRead("read", { path: "skills/../skills/code/SKILL.md" }, "/project", skills)?.name).toBe("engineering");
	});
	it("excludes references, other tools and incomplete args", () => {
		for (const args of [undefined, {}, { path: 1 }, { path: "skills/code/references/test.md" }]) expect(identifySkillRead("read", args, "/project", skills)).toBeUndefined();
		expect(identifySkillRead("bash", { path: skills[0].filePath }, "/project", skills)).toBeUndefined();
	});
	it("supports home paths and historical fallback", () => {
		expect(identifySkillRead("read", { path: "~/skills/old/SKILL.md" }, "/project", [])).toEqual({ name: "old", path: `${homedir()}/skills/old/SKILL.md` });
	});
	it("honors the effective catalog name", () => {
		expect(identifySkillRead("read", { path: skills[0].filePath }, "/project", [{ ...skills[0], name: "override" }])?.name).toBe("override");
	});
});
