import { expect, test } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { serializeMessage, splitSummaryFiles, type AgentMessage } from "../../server/serialize.js";
import { withSummaryReadRefs } from "../../server/summary-read-history.js";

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

const readCall = (id: string, path: string, offset?: number): AssistantMessage => ({
	role: "assistant",
	content: [{ type: "toolCall", id, name: "read", arguments: { path, ...(offset ? { offset } : {}) } }],
	api: "openai-completions", provider: "fixture", model: "fixture",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	stopReason: "toolUse", timestamp: 2,
});

test("summary paths reference the latest native Read results without embedding their content", () => {
	const sm = SessionManager.inMemory("/Users/alice/project");
	const external = "/Applications/pi.app/Contents/Resources/app/assets/skills/engineering/SKILL.md";
	sm.appendMessage(readCall("old", external));
	sm.appendMessage({ role: "toolResult", toolCallId: "old", toolName: "read", content: [{ type: "text", text: "old output" }], isError: false, timestamp: 3 });
	sm.appendMessage(readCall("latest", external));
	const latest = sm.appendMessage({ role: "toolResult", toolCallId: "latest", toolName: "read", content: [{ type: "text", text: "latest output" }], isError: false, timestamp: 4 });
	sm.appendMessage(readCall("relative", "src/App.tsx", 4));
	const relative = sm.appendMessage({ role: "toolResult", toolCallId: "relative", toolName: "read", content: [{ type: "text", text: "relative output" }], isError: false, timestamp: 5 });
	const id = sm.appendCompaction(`Done\n\n${block([external, "/Users/alice/project/src/App.tsx"], [])}`, null, 100);
	const entry = sm.getEntry(id)!;
	const files = splitSummaryFiles(entry.type === "compaction" ? entry.summary : "").files!;
	const enriched = withSummaryReadRefs(files, entry, sm);
	expect(enriched.readRefs?.[external]).toMatchObject({ entryId: latest, toolCallId: "latest" });
	expect(enriched.readRefs?.["/Users/alice/project/src/App.tsx"]).toMatchObject({ entryId: relative, toolCallId: "relative" });
	expect(enriched.readRefs?.["/Users/alice/project/src/App.tsx"].argumentsText).toContain('"offset":4');
	expect(JSON.stringify(enriched)).not.toContain("latest output");
});

test("branch summaries use only reads after their branch point", () => {
	const sm = SessionManager.inMemory("/tmp/branch-summary-read");
	const path = "/tmp/branch-summary-read/a.ts";
	const branchPoint = sm.appendMessage({ role: "user", content: "branch", timestamp: 1 });
	sm.appendMessage(readCall("read", path));
	const result = sm.appendMessage({ role: "toolResult", toolCallId: "read", toolName: "read", content: [{ type: "text", text: "output" }], isError: false, timestamp: 3 });
	const id = sm.branchWithSummary(branchPoint, `Branched\n\n${block([path], [])}`);
	const entry = sm.getEntry(id)!;
	const files = splitSummaryFiles(entry.type === "branch_summary" ? entry.summary : "").files!;
	expect(withSummaryReadRefs(files, entry, sm).readRefs?.[path]).toMatchObject({ entryId: result, toolCallId: "read" });

	const before = SessionManager.inMemory("/tmp/branch-summary-before");
	before.appendMessage(readCall("old", path));
	before.appendMessage({ role: "toolResult", toolCallId: "old", toolName: "read", content: [{ type: "text", text: "old" }], isError: false, timestamp: 3 });
	const boundary = before.appendMessage({ role: "user", content: "boundary", timestamp: 4 });
	const oldId = before.branchWithSummary(boundary, `Branched\n\n${block([path], [])}`);
	const oldEntry = before.getEntry(oldId)!;
	expect(withSummaryReadRefs(files, oldEntry, before).readRefs).toBeUndefined();
});
