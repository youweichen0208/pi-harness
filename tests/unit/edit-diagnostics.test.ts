import { afterEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEditTool, type ExtensionAPI, type ExtensionContext, type ToolResultEvent, type ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { editDiagnostics, editFailureHint } from "../../server/edit-diagnostics.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
async function fixture(text: string) {
	const cwd = mkdtempSync(join(tmpdir(), "edit-diagnostics-")); roots.push(cwd);
	writeFileSync(join(cwd, "file.txt"), text);
	let handler: ((event: ToolResultEvent, ctx: ExtensionContext) => Promise<ToolResultEventResult | undefined>) | undefined;
	await editDiagnostics({ on: (name: string, fn: typeof handler) => { if (name === "tool_result") handler = fn; } } as unknown as ExtensionAPI);
	const dispatch = (event: ToolResultEvent) => handler?.(event, { cwd } as ExtensionContext);
	return { cwd, dispatch, async edit(edits: { oldText: string; newText: string }[]) {
		const input = { path: "file.txt", edits };
		try {
			const result = await createEditTool(cwd).execute("test", input);
			await dispatch({ ...result, type: "tool_result", toolName: "edit", toolCallId: "test", input, isError: false } as ToolResultEvent);
			return result;
		}
		catch (error) {
			const event = { type: "tool_result", toolName: "edit", toolCallId: "test", input, content: [{ type: "text", text: String(error) }], isError: true, details: undefined } as ToolResultEvent;
			return { ...event, ...await dispatch(event) };
		}
	} };
}
it("adds current candidate text after a real native mismatch without writing the file", async () => {
	const text = 'selected = "external-value"\nuntouched = true\n';
	const f = await fixture(text);
	const result = await f.edit([{ oldText: 'selected = "old-value"', newText: 'selected = "new-value"' }]);
	const output = result.content.map(c => c.type === "text" ? c.text : "").join("\n");
	expect(output).toContain("external-value");
	expect(output).toContain("line 1");
	expect(readFileSync(join(f.cwd, "file.txt"), "utf8")).toBe(text);
	await f.edit([{ oldText: 'selected = "external-value"', newText: 'selected = "new-value"' }]);
	expect(readFileSync(join(f.cwd, "file.txt"), "utf8")).toBe('selected = "new-value"\nuntouched = true\n');
});

it("shows whitespace and ambiguity without choosing or applying a replacement", async () => {
	const f = await fixture("first:\n\tselected = 1\nsecond:\n\tselected = 1\n");
	const result = await f.edit([{ oldText: "\tselected = 1", newText: "x" }]);
	const output = JSON.stringify(result.content);
	expect(output).toContain("Candidate at line 2");
	expect(output).toContain("Candidate at line 4");
	expect(output).toContain("first:");
	expect(output).toContain("second:");
	expect(output).toContain("not confirmed matches");
	expect(readFileSync(join(f.cwd, "file.txt"), "utf8")).toContain("\tselected = 1");
});

it("counts repeated failures, clears on read, and keeps unrelated failures untouched", async () => {
	const f = await fixture("selected = 2\n");
	const edits = [{ oldText: "selected = 1", newText: "x" }];
	await f.edit(edits);
	expect(JSON.stringify((await f.edit(edits)).content)).toContain("Repeated edit failure (2)");
	await f.dispatch({ type: "tool_result", toolName: "read", toolCallId: "read", input: { path: "file.txt" }, content: [], isError: false, details: undefined });
	expect(JSON.stringify((await f.edit(edits)).content)).not.toContain("Repeated edit failure");
	expect(await f.dispatch({ type: "tool_result", toolName: "edit", toolCallId: "denied", input: { path: "file.txt" }, content: [{ type: "text", text: "Permission denied" }], isError: true, details: undefined })).toBeUndefined();
});

it.each(["x".repeat(256 * 1024 + 1), "binary\0payload"])("bounds diagnostic reads and output", async text => {
	const f = await fixture(text);
	const output = JSON.stringify((await f.edit([{ oldText: "missing", newText: "x" }])).content);
	expect(output).toContain("diagnostic preview omitted");
	expect(output.length).toBeLessThan(1000);
	expect(readFileSync(join(f.cwd, "file.txt"), "utf8")).toBe(text);
});

it("caps candidate text and labels CRLF without altering native line-ending behavior", () => {
	const hint = editFailureHint("\tselected = 2\r\n".repeat(1000), { edits: Array.from({ length: 10 }, () => ({ oldText: "  selected = 1\n".repeat(100) })) });
	expect(hint).toContain("CRLF");
	expect(hint).toContain("\\t");
	expect(hint.length).toBeLessThan(6300);
});
it("preserves overlap failure and supplies merge guidance", async () => {
	const f = await fixture("alpha\nbeta\ngamma\n");
	const result = await f.edit([{ oldText: "alpha\nbeta", newText: "x" }, { oldText: "beta\ngamma", newText: "y" }]);
	expect(result.content.some(c => c.type === "text" && c.text.includes("overlap"))).toBe(true);
	expect(readFileSync(join(f.cwd, "file.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
});
