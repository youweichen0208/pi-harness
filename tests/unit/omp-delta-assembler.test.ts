import { describe, expect, it } from "vitest";
import { OmpDeltaAssembler } from "../../server/omp/delta-assembler.js";
import { projectMessageWithMap } from "../../server/omp/presentation.js";

describe("OmpDeltaAssembler", () => {
	it("rebuilds thinking, narration, text, toolCall, and image blocks from OMP delta updates", () => {
		const asm = new OmpDeltaAssembler();
		asm.apply("message_start", { messageId: "msg-1", message: { role: "assistant", timestamp: 100, content: [] } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_start", contentIndex: 0, block: { type: "thinking", thinking: "" } } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Check " } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "code." } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "Check code.", block: { type: "thinking", thinkingSignature: "sig" } } });

		// Narration block marked at thinking_end
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_start", contentIndex: 1, block: { type: "thinking", thinking: "", narration: true } } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_delta", contentIndex: 1, delta: "Hello user!" } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_end", contentIndex: 1, content: "Hello user!", block: { type: "thinking", narration: true } } });

		// Split tool call JSON deltas followed by toolcall_end
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "toolcall_start", contentIndex: 2, block: { type: "toolCall", id: "tc-1", name: "read", arguments: {} } } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: '{"path":' } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: '"a.ts"}' } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "toolcall_end", contentIndex: 2, toolCall: { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "a.ts" } } } });

		// Text block
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_start", contentIndex: 3 } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", contentIndex: 3, delta: "Final " } });
		const latest = asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_end", contentIndex: 3, content: "Final answer." } });

		const projected = projectMessageWithMap(latest, 0);
		expect(projected?.narrationIndices.has(1)).toBe(true);
		expect(projected?.message.content).toEqual([
			{ type: "thinking", thinking: "Check code.", displaySummary: "Check code.", ended: true },
			{ type: "text", text: "Hello user!" },
			{ type: "toolCall", id: "tc-1", name: "read", argumentsText: '{"path":"a.ts"}' },
			{ type: "text", text: "Final answer." },
		]);
	});

	it("keeps an open assistant stream intact when a nested message starts and ends", () => {
		const asm = new OmpDeltaAssembler();
		asm.apply("message_start", { messageId: "msg-1", message: { role: "assistant", timestamp: 1, content: [] } });
		asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Part 1 " } });

		// Nested custom message
		asm.apply("message_start", { messageId: "msg-2", message: { role: "custom", customType: "advisor", display: true, content: "note", timestamp: 2 } });
		asm.apply("message_end", { messageId: "msg-2", message: { role: "custom", customType: "advisor", display: true, content: "note", timestamp: 2 } });

		// Original assistant stream resumes untouched
		const resumed = asm.apply("message_update", { messageId: "msg-1", message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Part 2" } }) as { content: { text: string }[] };
		expect(resumed.content[0].text).toBe("Part 1 Part 2");
	});
});
