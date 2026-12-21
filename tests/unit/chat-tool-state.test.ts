import { expect, test } from "vitest";
import { chatToolState } from "../../web/src/chat-tool-state.js";
import type { UiMessage } from "../../server/protocol.js";

const result: UiMessage = { id: "t-r", role: "toolResult", toolCallId: "r", toolName: "bash", content: [] };
test("distinguishes tool lifecycle before the authoritative result", () => {
	expect(chatToolState({ streaming: true, generating: true })).toBe("generating");
	expect(chatToolState({ streaming: true })).toBe("queued");
	expect(chatToolState({ streaming: true, status: { running: true } })).toBe("running");
	expect(chatToolState({ streaming: true, status: { running: false } })).toBe("finished");
	expect(chatToolState({ streaming: false, status: { running: false } })).toBe("unknown");
	expect(chatToolState({ streaming: true, result })).toBe("success");
	expect(chatToolState({ streaming: true, result: { ...result, details: { exitCode: 1 } } })).toBe("failed");
	expect(chatToolState({ streaming: false, result: { ...result, isError: true, details: { skipped: true } } })).toBe("skipped");
	expect(chatToolState({ streaming: false, result: { ...result, isError: true, details: { cancelled: true } } })).toBe("cancelled");
});
test("a late start without a result is interrupted at settlement", () => {
	expect(chatToolState({ streaming: false, status: { running: true } })).toBe("interrupted");
	expect(chatToolState({ streaming: true, abandoned: true })).toBe("skipped");
	expect(chatToolState({ streaming: true, abandoned: true, liveOutput: "start" })).toBe("interrupted");
});
