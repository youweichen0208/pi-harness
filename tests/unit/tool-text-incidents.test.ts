import { expect, test } from "vitest";
import type { UiMessage } from "../../server/protocol.js";
import { unexecutedInReply } from "../../web/src/tool-text.js";
const text = (id: string, text: string, role = "assistant"): UiMessage => ({ id, role, content: [{ type: "text", text }] });
const leak = '<invoke name="bash"><parameter name="command">echo test</parameter></invoke>';
test("only literal markup in native assistant text receives a read-only warning", () => {
	const assistant = text("leak", leak);
	const before = structuredClone(assistant);
	expect(unexecutedInReply(assistant)?.raw).toBe(leak);
	expect(unexecutedInReply(structuredClone(assistant))).toEqual(unexecutedInReply(assistant));
	expect(assistant).toEqual(before);
	expect(unexecutedInReply(text("user", leak, "user"))).toBeNull();
	expect(unexecutedInReply(text("example", "~~~xml\n" + leak + "\n~~~"))).toBeNull();
});

test("native tool calls and aborted or failed replies keep their original status", () => {
	const assistant = text("leak", leak);
	for (const stopReason of ["aborted", "error"]) expect(unexecutedInReply({ ...assistant, stopReason })).toBeNull();
	expect(unexecutedInReply({ ...assistant, content: [{ type: "toolCall", id: "tool", name: "read" }, ...assistant.content] })).toBeNull();
});
