import { expect, it } from "vitest";
import { commandReading, consecutiveAttempts, isProcessNarration, transcriptCommandLabel } from "../../web/src/command-reading.js";
it("reads literal labels and sed ranges without rewriting commands", () => {
 expect(commandReading('echo "=== 用户映射 ===" && sed -n \'1580,1620p\' backend/openai.py')).toEqual({title:"用户映射",command:"sed -n '1580,1620p' backend/openai.py",path:"backend/openai.py"});
 expect(commandReading("sed -n '1580,1620p' backend/openai.py").title).toBe("openai.py 1580–1620 行");
 expect(commandReading("echo hi && rm file").path).toBeUndefined();
 expect(commandReading("git show main:src/a.py 2>/dev/null").path).toBe("src/a.py");
});
it("only groups consecutive equal titles", () => {
 expect(consecutiveAttempts(["a", "a", "b", "a"], x=>x)).toEqual([["a","a"],["b"],["a"]]);
});
it("keeps conclusions and long paragraphs in body style", () => {
 expect(isProcessNarration("我先检查用户映射。 ")).toBe(true);
 for (const text of ["检查通过。", "我发现问题是权限检查缺失。", "## 下一步检查", "接下来检查" + "内容".repeat(30)]) expect(isProcessNarration(text)).toBe(false);
});

it("preserves the raw transcript command unless it has a literal heading", () => {
	expect(transcriptCommandLabel('echo "=== 检查配置 ===" && npm test', () => 'Run smoke tests')).toBe("检查配置");
	for (const command of [
		'echo "=== $TASK ===" && npm test',
		'cd /project && TASK=smoke npm test 2>&1 | tail -25',
		'python3 - <<EOF\nprint(1)\nEOF',
	]) expect(transcriptCommandLabel(command, () => "Run smoke tests")).toBe(command);
});

it("reads headings after cd and summarizes only the known smoke invocation", () => {
	expect(transcriptCommandLabel('cd "/a b" && echo "═══ CI browser tests ═══" && ls tests', () => "Smoke")).toBe("CI browser tests");
	expect(transcriptCommandLabel('cd /repo && node tests/run-smoke.mjs 2>&1 | tail -25', () => "Smoke")).toBe("Smoke");
	const compound = 'cd /repo && node tests/run-smoke.mjs && npm publish';
	expect(transcriptCommandLabel(compound, () => "Smoke")).toBe(compound);
});
