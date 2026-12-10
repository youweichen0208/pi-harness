import { beforeEach, describe, expect, it, vi } from "vitest";
import { isEmptyResult, isSearchCall, toolCallSignature, toolLoopGuard } from "../../server/tool-loop-guard.js";

interface ResultEvent {
	toolName: string;
	input: Record<string, unknown>;
	content: { type: "text" | "image"; text?: string }[];
	isError: boolean;
	parentToolCallId?: string;
	structuredContent?: Record<string, unknown>;
	details?: unknown;
	usage?: unknown;
}

interface HandlerResult { content?: ResultEvent["content"]; isError?: boolean; details?: unknown; structuredContent?: unknown; usage?: unknown }

function harness() {
	const handlers = new Map<string, (event: any) => unknown>();
	toolLoopGuard({ on: (event: string, handler: (event: any) => unknown) => { handlers.set(event, handler); } } as never);
	const end = (event: ResultEvent) => handlers.get("tool_result")?.(event) as HandlerResult | undefined;
	const userMessage = () => handlers.get("message_start")?.({ message: { role: "user" } });
	const settled = () => handlers.get("agent_settled")?.({});
	return { end, userMessage, settled, handlers };
}

const bash = (command: string, output = "match\n", extra: Partial<ResultEvent> = {}): ResultEvent => ({
	toolName: "bash", input: { command }, content: [{ type: "text", text: output }], isError: false, ...extra,
});
const hintOf = (result: { content?: ResultEvent["content"] } | undefined) => result?.content?.at(-1)?.text ?? "";

describe("tool loop guard", () => {
	beforeEach(() => { vi.unstubAllEnvs(); });

	it("normalizes arguments into a stable signature", () => {
		expect(toolCallSignature("bash", { command: "  rg   -n  x  " })).toBe(toolCallSignature("bash", { command: "rg -n x" }));
		expect(toolCallSignature("read", { path: "a", offset: 1 })).toBe(toolCallSignature("read", { offset: 1, path: "a" }));
		expect(toolCallSignature("bash", { command: "rg -n x" })).not.toBe(toolCallSignature("bash", { command: "rg -n y" }));
		expect(toolCallSignature("bash", { command: "rg -n x" })).not.toBe(toolCallSignature("read", { command: "rg -n x" }));
	});

	it("recognizes search calls and ignores plain listings and reads", () => {
		expect(isSearchCall("grep", {})).toBe(true);
		expect(isSearchCall("find", {})).toBe(true);
		expect(isSearchCall("source_search", {})).toBe(true);
		expect(isSearchCall("mcp_docs_query", {})).toBe(true);
		expect(isSearchCall("bash", { command: "rg -n TODO src" })).toBe(true);
		expect(isSearchCall("bash", { command: "cd repo && git grep TODO" })).toBe(true);
		expect(isSearchCall("bash", { command: "cat a | grep x" })).toBe(true);
		expect(isSearchCall("bash", { command: "ls -la" })).toBe(false);
		expect(isSearchCall("bash", { command: "mkdir -p build" })).toBe(false);
		expect(isSearchCall("read", { path: "a" })).toBe(false);
		expect(isSearchCall("ls", {})).toBe(false);
	});

	it("treats status-only output and native no-match text as empty", () => {
		const grepEmpty: ResultEvent = { toolName: "grep", input: {}, content: [{ type: "text", text: "No matches found" }], isError: false };
		const findEmpty: ResultEvent = { toolName: "find", input: {}, content: [{ type: "text", text: "No files found matching pattern" }], isError: false };
		const image: ResultEvent = { toolName: "grep", input: {}, content: [{ type: "image" }], isError: false };
		expect(isEmptyResult(bash("rg -n x", "", { isError: true, structuredContent: { exit_code: 1 } }))).toBe(true);
		expect(isEmptyResult(bash("rg -n x", "Command exited with code 1", { isError: true }))).toBe(true);
		expect(isEmptyResult(grepEmpty)).toBe(true);
		expect(isEmptyResult(findEmpty)).toBe(true);
		expect(isEmptyResult(bash("rg -n x", "   \n"))).toBe(true);
		expect(isEmptyResult(bash("rg -n x", "src/a.ts:1:x"))).toBe(false);
		expect(isEmptyResult(bash("rg -n x", "Command exited with code 2", { isError: true }))).toBe(false);
		expect(isEmptyResult(image)).toBe(false);
	});

	it("recognizes remote search receipts and separates no matches from SSH failures", () => {
		expect(isSearchCall("remote_exec", { command: "rg item src" })).toBe(true);
		const empty = (state: string, exitCode: number, output: string) => isEmptyResult({ toolName: "remote_exec",
			content: [{ type: "text", text: JSON.stringify({ state, exitCode, output }) }] });
		expect(empty("failed", 1, "")).toBe(true);
		expect(empty("failed", 2, "")).toBe(false);
		expect(empty("interrupted", 1, "")).toBe(false);
		expect(empty("done", 0, "matched")).toBe(false);
	});

	it("hints once on the third consecutive identical call and keeps the original result", () => {
		const { end } = harness();
		const event = bash("rg -n TODO src", "src/a.ts:1:TODO", { details: { truncation: undefined }, structuredContent: { exit_code: 0 }, usage: { input: 1, output: 2 } });
		expect(end(event)).toBeUndefined();
		expect(end(event)).toBeUndefined();
		const third = end(event);
		expect(hintOf(third)).toMatch(/3rd consecutive identical call to bash/);
		expect(third?.content?.[0]).toEqual(event.content[0]);
		expect(third?.isError).toBeUndefined();
		expect(third).toMatchObject({ details: event.details, structuredContent: { exit_code: 0 }, usage: { input: 1, output: 2 } });
		expect(hintOf(end(event))).toBe("");
	});

	it("resets the repeat counter when a different call or a new user message arrives", () => {
		const { end, userMessage } = harness();
		const event = bash("rg -n TODO src");
		end(event);
		end(event);
		end(bash("rg -n FIXME src"));
		end(event);
		expect(hintOf(end(event))).toBe("");

		const second = harness();
		second.end(event);
		second.end(event);
		second.userMessage();
		second.end(event);
		expect(hintOf(second.end(event))).toBe("");
	});

	it("hints on the second consecutive empty search and needs two more before repeating", () => {
		const { end } = harness();
		expect(end(bash("rg -n alpha src", "", { isError: true }))).toBeUndefined();
		const second = end(bash("rg -n beta src", "Command exited with code 1", { isError: true }));
		expect(hintOf(second)).toMatch(/2 consecutive searches returned no output/);
		expect(second?.content?.[0]?.text).toBe("Command exited with code 1");
		expect(second?.isError).toBeUndefined();
		expect(hintOf(end(bash("rg -n gamma src", "")))).toBe("");
		expect(hintOf(end(bash("rg -n delta src", "")))).toMatch(/2 consecutive searches/);
	});

	it("ignores empty output from non-search commands and non-empty searches", () => {
		const { end } = harness();
		end(bash("mkdir -p build", ""));
		expect(hintOf(end(bash("touch a", "")))).toBe("");
		end(bash("rg -n alpha src", ""));
		expect(hintOf(end(bash("rg -n alpha lib", "lib/a.ts:1:alpha")))).toBe("");
	});

	it("skips nested calls and todo or task tools", () => {
		const { end } = harness();
		const nested = bash("rg -n TODO src", "", { parentToolCallId: "call-1" });
		end(nested);
		expect(hintOf(end(nested))).toBe("");
		for (const toolName of ["engineering_todo", "bash_task", "remote_task"]) {
			const event: ResultEvent = { toolName, input: { action: "list" }, content: [{ type: "text", text: "" }], isError: false };
			end(event);
			end(event);
			expect(hintOf(end(event))).toBe("");
		}
	});

	it("clears counters when the agent settles", () => {
		const { end, settled } = harness();
		const event = bash("rg -n TODO src");
		end(event);
		end(event);
		settled();
		end(event);
		expect(hintOf(end(event))).toBe("");
	});

	it("adds nothing when PI_WEB_TOOL_LOOP_GUARD is off", () => {
		vi.stubEnv("PI_WEB_TOOL_LOOP_GUARD", "0");
		const { end, handlers } = harness();
		expect(handlers.size).toBe(0);
		const event = bash("rg -n TODO src");
		end(event);
		end(event);
		expect(end(event)).toBeUndefined();
		end(bash("rg -n alpha src", ""));
		expect(end(bash("rg -n beta src", ""))).toBeUndefined();
	});
});
