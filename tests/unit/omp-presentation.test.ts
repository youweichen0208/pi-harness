import { describe, expect, it } from "vitest";
import { hasProjectedMessage, projectMessage, projectMessageWithMap, projectThinkingStatus } from "../../server/omp/presentation.js";
import { isEmptyReply } from "../../web/src/collapsed-groups.js";

describe("OMP message & thinking projection", () => {
	it("populates both thinking and displaySummary for OMP thinking blocks", () => {
		const msg = projectMessage({
			role: "assistant",
			timestamp: 1000,
			content: [
				{ type: "thinking", thinking: "Step 1: inspect files." },
				{ type: "text", text: "Done." },
			],
		}, 0);
		expect(msg?.content).toEqual([
			{ type: "thinking", thinking: "Step 1: inspect files.", displaySummary: "Step 1: inspect files." },
			{ type: "text", text: "Done." },
		]);
	});

	it("presents OMP narration=true thinking blocks as visible answer text and records narrationIndices", () => {
		const result = projectMessageWithMap({
			role: "assistant",
			timestamp: 1000,
			content: [
				{ type: "thinking", thinking: "Private reasoning" },
				{ type: "thinking", thinking: "Here is the answer for you.", narration: true },
			],
		}, 0);
		expect(result?.narrationIndices.has(1)).toBe(true);
		expect(result?.narrationIndices.has(0)).toBe(false);
		expect(result?.message.content).toEqual([
			{ type: "thinking", thinking: "Private reasoning", displaySummary: "Private reasoning" },
			{ type: "text", text: "Here is the answer for you." },
		]);
	});

	it("preserves redactedThinking without marking the reply empty", () => {
		const msg = projectMessage({
			role: "assistant",
			timestamp: 1000,
			content: [{ type: "redactedThinking", data: "opaque-blob" }],
		}, 0);
		expect(msg?.content).toEqual([{ type: "thinking", thinking: "", displaySummary: "", redacted: true }]);
		expect(isEmptyReply(msg!)).toBe(false);
	});

	it("preserves anthropicServerTool blocks and accurately maps contentIndex past skipped fallback markers", () => {
		const result = projectMessageWithMap({
			role: "assistant",
			timestamp: 1000,
			content: [
				{ type: "fallback", from: {}, to: {} },
				{ type: "anthropicServerTool", block: { type: "server_tool_use", name: "web_search", input: { q: "omp" } } },
				{ type: "text", text: "Result text" },
			],
		}, 0);
		expect(result?.indexMap.get(0)).toBeUndefined();
		expect(result?.indexMap.get(1)).toBe(0);
		expect(result?.indexMap.get(2)).toBe(1);
		expect(result?.message.content[0]).toMatchObject({ type: "serverTool", name: "web_search" });
		expect(result?.message.content[1]).toEqual({ type: "text", text: "Result text" });
	});

	it("marks truncated=true on oversized thinking blocks", () => {
		const huge = "x".repeat(205_000);
		const msg = projectMessage({
			role: "assistant",
			timestamp: 1000,
			content: [{ type: "thinking", thinking: huge }],
		}, 0);
		expect(msg?.content[0]).toMatchObject({ type: "thinking", truncated: true });
	});

	it("projects bashExecution, pythonExecution, hookMessage, fileMention, and respects custom.display=false", () => {
		const bash = projectMessage({ role: "bashExecution", timestamp: 1, command: "ls -la", output: "README.md", exitCode: 0, cancelled: false, truncated: false }, 0);
		expect(bash?.content).toEqual([{ type: "bash", language: "bash", command: "ls -la", output: "README.md", exitCode: 0 }]);

		const py = projectMessage({ role: "pythonExecution", timestamp: 2, code: "print(1+1)", output: "2\n", exitCode: 0, cancelled: false, truncated: false }, 1);
		expect(py?.role).toBe("pythonExecution");
		expect(py?.content).toEqual([{ type: "bash", language: "python", command: "print(1+1)", output: "2\n", exitCode: 0 }]);

		const hookVisible = projectMessage({ role: "hookMessage", customType: "lint", content: "All clean", display: true, timestamp: 3 }, 2);
		expect(hookVisible).toMatchObject({ role: "custom", customType: "lint", content: [{ type: "text", text: "All clean" }] });
		expect(hasProjectedMessage({ role: "hookMessage", customType: "lint", content: "Hidden", display: false, timestamp: 3 })).toBe(false);

		const mention = projectMessage({ role: "fileMention", timestamp: 4, files: [{ path: "src/app.ts", content: "x", lineCount: 10 }] }, 3);
		expect(mention).toMatchObject({ role: "custom", customType: "file-mention", content: [{ type: "text", text: "- `src/app.ts` (10 lines)" }] });

		expect(hasProjectedMessage({ role: "custom", customType: "internal-ctx", content: "secret", display: false, timestamp: 5 })).toBe(false);
		expect(hasProjectedMessage({ role: "custom", customType: "file", content: "attached", display: false, timestamp: 5 })).toBe(true);
	});

	it("parses user questionText even without an entryId", () => {
		const msg = projectMessage({
			role: "user",
			timestamp: 10,
			content: 'Explain a.ts\n\n<file path="a.ts">\n```\nconst a = 1;\n```\n</file>',
		}, 0);
		expect(msg?.questionText).toBe("Explain a.ts");
	});

	it("derives read-only thinkingStatus from OMP native state", () => {
		expect(projectThinkingStatus({ configuredThinkingLevel: "auto", thinkingLevel: "high", thinkingLevels: ["off", "low", "high"] }, { reasoning: true })).toEqual({ mode: "auto", level: "high" });
		expect(projectThinkingStatus({ thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"] }, { reasoning: true })).toEqual({ mode: "level", level: "medium" });
		expect(projectThinkingStatus({ thinkingLevel: "high", thinkingLevels: ["off", "high"] }, { reasoning: true })).toEqual({ mode: "single", level: "high" });
		expect(projectThinkingStatus({ thinkingLevel: "off", thinkingLevels: [] }, { reasoning: false })).toBeNull();
	});
});
