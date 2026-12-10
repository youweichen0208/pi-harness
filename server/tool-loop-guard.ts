import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Consecutive identical calls before the repeat hint fires. */
const REPEAT_LIMIT = 3;
/** Consecutive empty search results before the empty hint fires. */
const EMPTY_LIMIT = 2;
/** Tools whose own contracts already govern repetition (todo bookkeeping, background delivery). */
export const LOOP_GUARD_SKIPPED_TOOLS: ReadonlySet<string> = new Set(["engineering_todo", "bash_task", "remote_task"]);
const SEARCH_TOOL = /(^|[_-])(search|grep|find|query)$/i;
const SEARCH_COMMAND = /(?:^|[|;&(]\s*)(?:sudo\s+)?(?:rg|grep|egrep|fgrep|ag|ack|fd|find|git\s+grep)\s/;
/** Search tools report "no matches" as exit code 1; any other status line is a real failure. */
const NO_MATCH_STATUS = /^Command exited with code 1$/;
const NATIVE_EMPTY = /^(?:No matches found|No files found matching pattern)$/i;

interface ResultLike { toolName?: string; content?: { type: string; text?: string }[] }

const normalizeText = (value: string) => value.trim().replace(/\s+/g, " ");
function canonical(value: unknown): unknown {
	if (typeof value === "string") return normalizeText(value);
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === "object") {
		const source = value as Record<string, unknown>;
		return Object.fromEntries(Object.keys(source).sort().map(key => [key, canonical(source[key])]));
	}
	return value;
}

/** Same tool with the same arguments, ignoring argument order and whitespace. */
export function toolCallSignature(toolName: string, input: Record<string, unknown>): string {
	return `${toolName}:${JSON.stringify(canonical(input ?? {}))}`;
}

/** Search tools, and shells whose command runs a search in any pipeline segment. */
export function isSearchCall(toolName: string, input: Record<string, unknown>): boolean {
	if (toolName === "grep" || toolName === "find" || SEARCH_TOOL.test(toolName)) return true;
	if (toolName !== "bash" && toolName !== "powershell" && toolName !== "remote_exec") return false;
	return typeof input?.command === "string" && SEARCH_COMMAND.test(input.command);
}

/** No output at all, or only the "no matches" status a search tool reports. */
export function isEmptyResult(event: ResultLike): boolean {
	const content = event.content ?? [];
	if (event.toolName === "remote_exec") {
		if (content.length !== 1 || content[0].type !== "text") return false;
		try {
			const result = JSON.parse(content[0].text ?? "");
			return (result?.state === "done" || (result?.state === "failed" && result.exitCode === 1))
				&& !result.error && typeof result.output === "string" && !result.output.trim();
		} catch { return false; }
	}
	if (!content.length) return true;
	if (content.some(part => part.type !== "text")) return false;
	const lines = content.flatMap(part => (part.text ?? "").replace(/\r\n?/g, "\n").split("\n"));
	while (lines.length && NO_MATCH_STATUS.test(lines[lines.length - 1].trim())) lines.pop();
	const text = lines.join("\n").trim();
	return text === "" || NATIVE_EMPTY.test(text);
}

export function toolLoopGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const value = env.PI_WEB_TOOL_LOOP_GUARD?.trim().toLowerCase();
	return value !== "0" && value !== "off" && value !== "false";
}

function ordinal(value: number): string {
	const mod100 = value % 100;
	if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
	return `${value}${["th", "st", "nd", "rd"][value % 10] ?? "th"}`;
}

/**
 * Hints only: never blocks a call, retries, rewrites arguments or changes the
 * original output. Counters live for one user turn and reset when it settles.
 */
export const toolLoopGuard: ExtensionFactory = pi => {
	if (!toolLoopGuardEnabled()) return;
	let lastSignature = "";
	let repeats = 0;
	let empties = 0;
	const hinted = new Set<string>();
	const reset = () => {
		lastSignature = "";
		repeats = 0;
		empties = 0;
		hinted.clear();
	};
	pi.on("message_start", event => { if (event.message?.role === "user") reset(); });
	pi.on("agent_settled", reset);
	pi.on("tool_result", event => {
		if (event.parentToolCallId || LOOP_GUARD_SKIPPED_TOOLS.has(event.toolName)) return;
		const signature = toolCallSignature(event.toolName, event.input);
		repeats = signature === lastSignature ? repeats + 1 : 1;
		lastSignature = signature;
		empties = isSearchCall(event.toolName, event.input) && isEmptyResult(event) ? empties + 1 : 0;
		let hint = "";
		if (repeats >= REPEAT_LIMIT && !hinted.has(signature)) {
			hinted.add(signature);
			empties = 0;
			hint = `Repeated call guard: this is the ${ordinal(repeats)} consecutive identical call to ${event.toolName}. The result has not changed; change the arguments, batch the remaining probes into one call, or stop and report what is blocking you.`;
		} else if (empties >= EMPTY_LIMIT) {
			empties = 0;
			hint = `Empty-result guard: ${EMPTY_LIMIT} consecutive searches returned no output. Verify the path and pattern (spelling, case, wider directory), or stop searching and report what you could not find.`;
		}
		if (!hint) return;
		// The SDK drops details, structured content and usage unless a handler passes them through.
		return {
			content: [...event.content, { type: "text", text: hint }],
			...(event.details === undefined ? {} : { details: event.details }),
			...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
			...(event.usage === undefined ? {} : { usage: event.usage }),
		};
	});
};
