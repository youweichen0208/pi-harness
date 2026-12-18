import { describe, expect, it } from "vitest";
import { projectMessage } from "../../server/pi/presentation.js";
import { projectToolResult } from "../../server/pi/tool-presentation.js";
import { agentIndex } from "../../server/pi/extensions/agent-history.js";
import type { UiMessage } from "../../server/protocol.js";

describe("Pi diagnostic projections", () => {
	it("projects AssistantMessage diagnostics including reasoning drops and generic errors", () => {
		const projected = projectMessage({
			role: "assistant",
			timestamp: 1000,
			content: [{ type: "text", text: "Answer" }],
			diagnostics: [
				{
					type: "anthropic_reasoning_dropped",
					timestamp: 1001,
					details: { transformations: [{ type: "drop", reason: "missing_signature" }] },
				},
				{
					type: "provider_warning",
					timestamp: 1002,
					error: { message: "Rate limit nearing for bearer secret-token-1234567890" },
				},
			],
		}, 0);
		expect(projected?.diagnostics).toBeDefined();
		expect(projected?.diagnostics?.length).toBe(2);
		expect(projected?.diagnostics?.[0].type).toBe("anthropic_reasoning_dropped");
		expect(projected?.diagnostics?.[0].message).toContain("missing_signature");
		expect(projected?.diagnostics?.[1].type).toBe("provider_warning");
		expect(projected?.diagnostics?.[1].message).toContain("Rate limit nearing");
	});

	it("projects fullOutputError on bashExecution messages", () => {
		const projected = projectMessage({
			role: "bashExecution",
			timestamp: 2000,
			command: "seq 1 100000",
			output: "truncated output",
			exitCode: 0,
			truncated: true,
			fullOutputError: "ENOSPC: no space left on device",
		}, 1);
		const block = projected?.content[0];
		expect(block?.type).toBe("bash");
		expect((block as { fullOutputError?: string }).fullOutputError).toBe("ENOSPC: no space left on device");
	});

	it("projects fullOutputError and safe truncation stats on tool results without leaking fullOutputPath", () => {
		const out: UiMessage = { id: "t-1", role: "toolResult", toolName: "bash", toolCallId: "c1", content: [] };
		projectToolResult(out, {
			exitCode: 0,
			fullOutputError: "EACCES: permission denied",
			fullOutputPath: "/tmp/secret-local-path.log",
			truncation: {
				truncated: true,
				truncatedBy: "lines",
				totalLines: 5000,
				outputLines: 2000,
				totalBytes: 120000,
				outputBytes: 50000,
				fullOutputPath: "/tmp/secret-local-path.log",
			},
		});
		const details = out.details as Record<string, unknown>;
		expect(details.fullOutputError).toBe("EACCES: permission denied");
		expect(details.truncation).toEqual({
			truncated: true,
			truncatedBy: "lines",
			totalLines: 5000,
			outputLines: 2000,
			totalBytes: 120000,
			outputBytes: 50000,
		});
		expect(JSON.stringify(details)).not.toContain("secret-local-path");
	});

	it("retains bounded error detail on PiAgent index entries", () => {
		const agent = agentIndex({
			id: "child-1",
			name: "scout",
			status: "failed",
			task: "inspect repo",
			parentToolCallId: "call_1",
			error: "Provider rejected request: invalid schema",
		});
		expect(agent?.error).toBe("Provider rejected request: invalid schema");
	});
});
