import { describe, expect, it } from "vitest";
import { changePreviewDue, serializeChangePreview, CHANGE_PREVIEW_INTERVAL_MS } from "../../server/serialize.js";

const parse = (text?: string) => JSON.parse(text ?? "{}") as Record<string, unknown>;

describe("serializeChangePreview", () => {
	it("keeps partial write arguments parseable", () => {
		const block = serializeChangePreview({ id: "w1", name: "write", arguments: { file_path: "a.ts", content: "const a = 1;\nconst b" } });
		expect(block).toMatchObject({ type: "toolCall", id: "w1", name: "write" });
		expect(parse(block.argumentsText)).toEqual({ file_path: "a.ts", content: "const a = 1;\nconst b" });
		expect(block.argumentsTruncated).toBeUndefined();
	});

	it("keeps partial edit arguments parseable", () => {
		const block = serializeChangePreview({ id: "e1", name: "edit", arguments: { file_path: "a.ts", edits: [{ oldText: "old", newText: "ne" }] } });
		expect(parse(block.argumentsText)).toEqual({ file_path: "a.ts", edits: [{ oldText: "old", newText: "ne" }] });
	});

	it("retains the path and replacement when oldText exceeds the preview budget", () => {
		const edits = [{ oldText: "x".repeat(30_000), newText: "y".repeat(500) }];
		const result = serializeChangePreview({ id: "e", name: "edit", arguments: { edits, path: "file.ts" } });
		expect(JSON.parse(result.argumentsText!)).toMatchObject({ path: "file.ts", edits: [{ newText: edits[0].newText }] });
		expect(result.argumentsTruncated).toBe(true);
	});

	it("trims over-budget strings instead of breaking the JSON", () => {
		const content = "x".repeat(60_000);
		const block = serializeChangePreview({ id: "w1", name: "write", arguments: { file_path: "a.ts", content } });
		const args = parse(block.argumentsText);
		expect(typeof args.content).toBe("string");
		expect((args.content as string).length).toBeLessThan(content.length);
		expect((args.content as string).startsWith("xxxx")).toBe(true);
		expect(block.argumentsText!.length).toBeLessThanOrEqual(20_000);
		expect(block.argumentsTruncated).toBe(true);
	});

	it("still sends a parseable preview when structural overhead dominates", () => {
		const edits = Array.from({ length: 4000 }, (_, index) => ({ oldText: `o${index}`, newText: `n${index}` }));
		const block = serializeChangePreview({ id: "e1", name: "edit", arguments: { file_path: "a.ts", edits } });
		expect(() => parse(block.argumentsText)).not.toThrow();
		expect(block.argumentsText!.length).toBeLessThanOrEqual(20_000);
		expect((parse(block.argumentsText).edits as unknown[]).length).toBeLessThan(edits.length);
		expect(block.argumentsTruncated).toBe(true);
	});

	it("treats a literal __proto__ key as data", () => {
		const block = serializeChangePreview({ id: "w1", name: "write", arguments: JSON.parse('{"__proto__":{"content":"evil"},"content":"real"}') });
		expect(parse(block.argumentsText).content).toBe("real");
	});

	it("sends a bare block when there are no object arguments", () => {
		expect(serializeChangePreview({ id: "w1", name: "write", arguments: undefined })).toEqual({ type: "toolCall", id: "w1", name: "write" });
		expect(serializeChangePreview({ id: "w1", name: "write", arguments: "text" })).toEqual({ type: "toolCall", id: "w1", name: "write" });
	});
});

describe("changePreviewDue", () => {
	it("always sends the start and the end of a call", () => {
		expect(changePreviewDue(1000, "toolcall_start", 1000)).toBe(true);
		expect(changePreviewDue(1000, "toolcall_end", 1000)).toBe(true);
	});

	it("coalesces intermediate deltas by time", () => {
		expect(changePreviewDue(undefined, "toolcall_delta", 1000)).toBe(true);
		expect(changePreviewDue(1000, "toolcall_delta", 1000 + CHANGE_PREVIEW_INTERVAL_MS - 1)).toBe(false);
		expect(changePreviewDue(1000, "toolcall_delta", 1000 + CHANGE_PREVIEW_INTERVAL_MS)).toBe(true);
	});
});
