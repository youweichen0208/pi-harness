import { expect, test } from "vitest";
import { serializeMessage, splitSummaryFiles, type AgentMessage } from "../../server/serialize.js";

const block = (read: string[], modified: string[]) => [
	read.length ? `<read-files>\n${read.join("\n")}\n</read-files>` : "",
	modified.length ? `<modified-files>\n${modified.join("\n")}\n</modified-files>` : "",
].filter(Boolean).join("\n\n");

test("summary file blocks become data and leave the prose clean", () => {
	const summary = `## Goals\nShip the fix.\n\n${block(["src/a.ts", "src/b.ts"], ["src/c.ts"])}`;
	const { text, files } = splitSummaryFiles(summary);
	expect(text).toBe("## Goals\nShip the fix.");
	expect(files).toEqual({ read: ["src/a.ts", "src/b.ts"], modified: ["src/c.ts"] });
});

test("a summary without file blocks is returned untouched", () => {
	const summary = "## Goals\nMention <read-files> inline without a block.";
	expect(splitSummaryFiles(summary)).toEqual({ text: summary });
});

test("only trailing blocks are parsed, in either order", () => {
	const readFirst = splitSummaryFiles(`Body\n\n${block(["a"], ["b"])}`);
	expect(readFirst.files).toEqual({ read: ["a"], modified: ["b"] });
	// A <modified-files> paragraph the model wrote mid-summary stays as prose.
	const inline = "Body mentions <modified-files> as text.\nMore prose.";
	expect(splitSummaryFiles(inline)).toEqual({ text: inline });
});

test("empty blocks do not produce a card", () => {
	expect(splitSummaryFiles("Body\n\n<read-files>\n\n</read-files>")).toEqual({ text: "Body\n\n<read-files>\n\n</read-files>" });
});

test("compaction and branch summaries expose summaryFiles end to end", () => {
	const compaction: AgentMessage = { role: "compactionSummary", summary: `Compacted.\n\n${block(["x/y.ts"], [])}`, tokensBefore: 1000, timestamp: 7 };
	const message = serializeMessage(compaction, 0);
	expect(message?.role).toBe("compactionSummary");
	expect(message?.summaryFiles).toEqual({ read: ["x/y.ts"], modified: [] });
	expect((message?.content[0] as { text: string }).text).toBe("Compacted.");

	const branch: AgentMessage = { role: "branchSummary", summary: `Branched.\n\n${block(["m/n.ts"], ["o/p.ts"])}`, fromId: "e1", timestamp: 8 };
	const branchMessage = serializeMessage(branch, 1);
	expect(branchMessage?.id).toBe("bs-8-1");
	expect(branchMessage?.summaryFiles).toEqual({ read: ["m/n.ts"], modified: ["o/p.ts"] });
	expect((branchMessage?.content[0] as { text: string }).text).toBe("Branched.");
});

test("file lists are bounded for display", () => {
	const many = Array.from({ length: 260 }, (_, index) => `src/file-${index}.ts`);
	const { files } = splitSummaryFiles(`Body\n\n${block(many, [])}`);
	expect(files?.read).toHaveLength(200);
	expect(files?.read[0]).toBe("src/file-0.ts");
});
