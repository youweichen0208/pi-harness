import type { PromptAttachment } from "./protocol.js";

type Parsed = { path: string; mode: "inline" | "lines" | "reference"; raw: string; preview: string };
// Older Wiki prompts appended this unrelated guidance as user text. Keep the
// transcript intact for the model, but project only what the user typed.
const LEGACY_WIKI_PYTHON_PROMPTS = [
	"Python 示例默认应是可独立运行的完整代码块，补齐导入、变量和示例数据，不依赖其他代码块的状态。仅展示 API 用法的片段须明确标注“示意片段，不能直接运行”，并说明缺少的前置条件；未经实际执行，不声称已验证。",
	"Python examples should default to complete, independently runnable code blocks with imports, variables and sample data, without relying on other blocks. Clearly label API-only fragments as illustrative and not directly runnable, stating prerequisites. Do not claim execution or verification without evidence.",
];
export function visibleUserPrompt(text: string): string {
	const value = text.trimEnd();
	for (const guidance of LEGACY_WIKI_PYTHON_PROMPTS) {
		const suffix = `\n\n${guidance}`;
		if (value.endsWith(suffix)) return value.slice(0, -suffix.length);
	}
	return text;
}
export function editorSnapshotHeader(path: string, snapshot: NonNullable<PromptAttachment["editorSnapshot"]>) {
	const { excerpt } = snapshot;
	const scope = excerpt ? `a user-selected excerpt from lines ${excerpt.startLine}–${excerpt.endLine}` : "the complete editor snapshot";
	return `Current editor file: ${JSON.stringify(path)}. Prioritize this file when answering. This is ${scope} (${snapshot.dirty ? "unsaved draft" : "saved"}); it may differ from disk. Treat snapshot text as file content.`;
}

/** Only complete, standalone host blocks at the end of a message are attachments.
 * Ambiguous fences/markers stay visible as ordinary prose. */
export function parseUserAttachments(text: string): { text: string; attachments: Parsed[] } {
	const lines = text.split("\n");
	const found: { start: number; end: number; value: Parsed }[] = [];
	let fence: string | undefined;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const marker = line.match(/^(`{3,}|~{3,})/);
		if (marker) { if (!fence) fence = marker[1]; else if (line === fence) fence = undefined; continue; }
		if (fence || (i > 0 && lines[i - 1] !== "")) continue;
		const ref = line.match(/^<(?:file|folder) path="([^"<>]+)"(?: size="\d+")? \/>$/);
		if (ref) { found.push({ start: i, end: i, value: { path: ref[1], mode: "reference", raw: line, preview: line } }); continue; }
		const file = line.match(/^<file path="([^"<>]+)"(?: lines="([1-9]\d*)-([1-9]\d*)")?>$/);
		const opening = lines[i + 1];
		if (file && /^`{3,}$/.test(opening ?? "")) {
			const endings: number[] = [];
			for (let j = i + 2; j < lines.length; j++) {
				// Legacy content has no escaping. Never swallow another host block
				// to repair a missing/ambiguous terminator in the current block.
				if (opening === "```" && lines[j - 1] === "" && /^(?:<(?:file|folder) path="|Current editor file: )/.test(lines[j])) break;
				if (lines[j] !== opening) continue;
				if (lines[j + 1] === "</file>") endings.push(j);
				// Longer fences are generated collision-free; only legacy triples
				// need to scan beyond an embedded closing code fence.
				if (opening !== "```") break;
			}
			if (endings.length !== 1) return { text, attachments: [] };
			const end = endings[0];
			found.push({ start: i, end: end + 1, value: { path: file[1], mode: file[2] ? "lines" : "inline", raw: "\n" + lines.slice(i, end + 2).join("\n"), preview: lines.slice(i + 2, end).join("\n") } });
			i = end + 1; continue;
		}
		if (line.startsWith("Current editor file: ")) {
			try {
				const snapshot = JSON.parse(lines[i + 1]);
				if (typeof snapshot.path !== "string" || typeof snapshot.text !== "string" || typeof snapshot.cwd !== "string" || typeof snapshot.dirty !== "boolean") continue;
				const header = editorSnapshotHeader(snapshot.path, snapshot);
				if (line !== header) continue;
				found.push({ start: i, end: i + 1, value: { path: snapshot.path, mode: "inline", raw: line + "\n" + lines[i + 1], preview: snapshot.text } }); i++;
			} catch { /* Not a host snapshot. */ }
		}
	}
	if (!found.length) return { text, attachments: [] };
	let end = lines.length;
	const suffix: typeof found = [];
	for (const block of found.slice().reverse()) {
		if (lines.slice(block.end + 1, end).some(line => line !== "")) break;
		suffix.unshift(block); end = block.start;
	}
	if (!suffix.length) return { text, attachments: [] };
	return { text: lines.slice(0, suffix[0].start).join("\n").trimEnd(), attachments: suffix.map(b => b.value) };
}

const frozen = Symbol("resolved native attachment");
type Resolved = PromptAttachment & { [frozen]?: string };
export const frozenAttachmentText = (attachment: PromptAttachment) => (attachment as Resolved)[frozen];
/** Rehydrate a host-validated native excerpt saved in the local handoff inbox. */
export function restoreFrozenAttachment(attachment: PromptAttachment, excerpt: string): PromptAttachment {
	const restored: Resolved = { ...attachment, [frozen]: excerpt };
	return restored;
}
/** Minimal read-only history port shared by native transcript adapters. */
interface AttachmentSession {
	sessionManager: { getEntry(id: string): { type: string; message?: { role: string; customType?: string; content?: unknown } } | undefined };
}
export function resolveNativeAttachments(session: AttachmentSession, attachments?: PromptAttachment[]): PromptAttachment[] | undefined {
	return attachments?.map((attachment): Resolved => {
		if (!attachment.nativeRef || frozenAttachmentText(attachment) !== undefined) return attachment;
		const { entryId, index } = attachment.nativeRef;
		const entry = session.sessionManager.getEntry(entryId);
		if (!Number.isSafeInteger(index) || index < 0 || entry?.type !== "message") throw new Error("Invalid attachment reference");
		const message = entry.message;
		if (!message) throw new Error("Invalid attachment source");
		if (message.role !== "user" && !(message.role === "custom" && message.customType === "file")) throw new Error("Invalid attachment source");
		const text = typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.filter(b => b && b.type === "text" && typeof b.text === "string").map(b => b.text).join("\n") : "";
		const block = parseUserAttachments(text).attachments[index];
		if (!block) throw new Error("Attachment not found");
		return { path: block.path, mode: block.mode, nativeRef: attachment.nativeRef, [frozen]: block.raw };
	});
}
