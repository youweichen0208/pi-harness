import { expect, test } from "vitest";
import { reviewTurns, type ChangedFile, type ReviewTurn } from "../../web/src/changes.js";
import { artifactPaths, artifactTitle, workspaceArtifacts } from "../../web/src/workspace-artifacts.js";

function file(path: string, op: ChangedFile["op"] = "create", oldPath?: string): ChangedFile {
	return { path, oldPath, op, added: 0, removed: 0, counted: true, lines: [] };
}
function turn(...files: ChangedFile[]): ReviewTurn {
	return { id: "test", title: "", anchor: "", files, omitted: 0 };
}

test("the overview uses successful document edits, ignoring reads, failures and unfinished writes", () => {
	const turns = reviewTurns([
		{ id: "u", role: "user", content: [] },
		{ id: "a", role: "assistant", content: [
			{ type: "toolCall", name: "read", id: "read", argumentsText: '{"path":"notes.md"}' },
			{ type: "toolCall", name: "write", id: "failed", argumentsText: '{"path":"failed.txt"}' },
			{ type: "toolCall", name: "write", id: "pending", argumentsText: '{"path":"pending.md"}' },
			{ type: "toolCall", name: "write", id: "success", argumentsText: '{"path":"/repo/guide.md","content":"abc"}' },
		] },
		{ id: "r1", role: "toolResult", toolCallId: "read", content: [] },
		{ id: "r2", role: "toolResult", toolCallId: "failed", isError: true, content: [] },
		{ id: "r3", role: "toolResult", toolCallId: "success", content: [] },
	], "/repo");
	expect(artifactPaths(turns)).toEqual(["guide.md"]);
});

test("newest edits come first, respecting subsequent moves, deletions and project boundaries", () => {
	expect(artifactPaths([
		turn(file("guide.md"), file("old.pdf"), file("leave.txt"), file("docs/overview.md"), file("source.ts")),
		turn(file("manual.md", "move", "guide.md"), file("old.pdf", "delete"), file("updated.svg"), file("leave.js", "move", "leave.txt")),
		turn(file("docs/overview.md", "update"), file("local://PLAN.md"), file("../notes.md"), file("/etc/x.md"), file("C:/tmp/doc.md")),
	])).toEqual(["docs/overview.md", "updated.svg", "manual.md"]);
});

test("a plan review replaces the corresponding local draft but keeps same-named workspace documents", () => {
	const local = ["PLAN.md", "walkthrough.md", "image.png"];
	expect(workspaceArtifacts(["PLAN.md"], local, { id: "rev", title: "New plan" })).toEqual([
		{ kind: "plan", path: "rev", title: "New plan" },
		{ kind: "local", path: "walkthrough.md", title: "Walkthrough" },
		{ kind: "file", path: "PLAN.md", title: "PLAN" },
	]);
	expect(workspaceArtifacts([], local)[0]).toMatchObject({ kind: "local", path: "PLAN.md" });
	expect(artifactTitle("docs/implementation-plan_phase3.md")).toBe("Implementation Plan Phase3");
	expect(artifactTitle("分析/发布说明.md")).toBe("发布说明");
	expect(artifactTitle("images/flow.png")).toBe("Flow.png");
});
