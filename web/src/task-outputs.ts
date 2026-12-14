import type { UiMessage, UiToolCallBlock } from "../../server/protocol.js";
import { matchToolResults } from "./tool-results.js";
import { editWriteChange, fileOutcomes } from "./edit-write-presentation.js";

/** Normalize lexical aliases only; never infer filesystem changes from shell text. */
export function outputPath(path: string, cwd: string): string {
	const normalize = (value: string) => {
		const parts: string[] = [];
		for (const part of value.replace(/\\/g, "/").split("/")) {
			if (part === ".") continue;
			if (part === ".." && parts.length && parts.at(-1) !== ".." && parts.at(-1) !== "") parts.pop();
			else parts.push(part);
		}
		return parts.join("/");
	};
	const root = normalize(cwd).replace(/\/$/, "");
	const normalized = normalize(path);
	// macOS may give OMP /var or /tmp while Node's realpath has /private.
	const relativeTo = (base: string, value: string) => base && value.startsWith(base + "/") ? value.slice(base.length + 1) : undefined;
	const publicPath = (value: string) => value.replace(/^\/private(?=\/(var|tmp)(?:\/|$))/, "");
	return relativeTo(root, normalized) ?? relativeTo(publicPath(root), publicPath(normalized)) ?? normalized;
}

export function startsTurn(message: UiMessage) {
	return message.role === "user";
}

/** A successful command is not necessarily a file operation. */
export function hasFileOutcome(call: UiToolCallBlock, result?: UiMessage) {
	if (result) for (const file of fileOutcomes(call, result)) if (!file.error) return true;
	return false;
}

/** Use the same call/result associations as search and the transcript.
 * Failed batches may still contain individually confirmed changes. */
export function* turnEdits(messages: readonly UiMessage[]) {
	const start = messages.findLastIndex(startsTurn);
	if (start < 0) return;
	for (const { call, result } of matchToolResults(messages, start).values()) {
		for (const item of fileOutcomes(call, result)) {
			if (item.error) continue;
			const change = editWriteChange(call, item.result, Infinity);
			if (change) yield { id: call.id, change };
		}
	}
}
