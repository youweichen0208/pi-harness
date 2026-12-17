import { describe, expect, it } from "vitest";
import { wikiComparison, wikiLineChanges } from "../../server/wiki-history.js";

describe("Wiki version comparisons", () => {
	it("groups related lines and separates edits across unchanged text", () => {
		const result = wikiComparison("old\nstart\nsame\nend\n", "new\nsame\nend\nmore\n");
		expect(result.count).toBe(2);
		expect(result.parts).toEqual([
			{ before: "old\nstart\n", after: "new\n", change: 1 },
			{ before: "same\nend\n", after: "same\nend\n" },
			{ before: "", after: "more\n", change: 2 },
		]);
	});
	it("preserves both inputs with repeated lines, empty sides and mixed line endings", () => {
		const values = ["", "A", "A\n", "A\r\n", "\n", "A\nA\n", "B\nA\n\nB\n", "A\nB\nA\n", "文\nA\n文\n"];
		for (const draft of values) for (const disk of values) {
			const { count, parts, approximate } = wikiComparison(draft, disk);
			expect(approximate).toBeFalsy();
			expect(count === 0).toEqual(draft === disk);
			expect(parts.map(p => p.before).join("")).toBe(draft);
			expect(parts.map(p => p.after).join("")).toBe(disk);
			const edits = parts.filter(p => p.change);
			expect(edits.map(p => p.change)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
			const size = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g)?.length ?? 0;
			expect(wikiLineChanges(draft, disk)).toEqual({
				additions: edits.reduce((n, part) => n + size(part.after), 0),
				deletions: edits.reduce((n, part) => n + size(part.before), 0),
			});
			for (const part of parts) expect(part.before === part.after).toBe(!part.change);
		}
	});
	it("falls back explicitly for large rewrites while keeping the complete documents", () => {
		const before = "keep\n" + "x\n".repeat(300), after = "keep\n" + "y\n".repeat(300);
		const { parts, approximate } = wikiComparison(before, after);
		expect(approximate).toBe(true);
		expect(parts.map(p => p.before).join("")).toBe(before);
		expect(parts.map(p => p.after).join("")).toBe(after);
		expect(parts.find(p => p.change)?.before).toBe("x\n");
	});
});
