import { expect, it } from "vitest";
import { type AgentMessage, serializeMessage } from "../../server/serialize.js";

function block(api: string, thinkingSignature: string, redacted = false) {
	const message = { role: "assistant", api, timestamp: 100, content: [{ type: "thinking", thinking: "provider text", thinkingSignature, redacted }] } as AgentMessage;
	return serializeMessage(message, 0)?.content[0];
}

it("projects only supported public summaries, including restored Responses items", () => {
	const signature = JSON.stringify({
		type: "reasoning", encrypted_content: "opaque", content: [{ type: "reasoning_text", text: "private" }],
		summary: [{ type: "summary_text", text: "Public summary." }],
	});
	expect(block("openai-responses", signature)).toMatchObject({ displaySummary: "Public summary.", segmentId: "stream-100:0" });
	expect(block("openai-completions", signature)).not.toHaveProperty("displaySummary");
	expect(block("openai-responses", "opaque")).not.toHaveProperty("displaySummary");
	expect(block("google-vertex", "")).toMatchObject({ displaySummary: "provider text" });
	expect(block("google-vertex", "", true)).not.toHaveProperty("displaySummary");
});
