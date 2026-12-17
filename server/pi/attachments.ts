import type { PromptAttachment } from "../protocol.js";
import { frozenAttachmentText, resolveNativeAttachments } from "../user-attachments.js";
import type { AttachmentMessage } from "../attachments.js";
import type { PiChat } from "./chat.js";

export function composePiPrompt(text: string, asides: { message: AttachmentMessage }[], template = false) {
	const images: { type: "image"; data: string; mimeType: string }[] = [];
	const content: string[] = [];
	for (const aside of asides) for (const block of typeof aside.message.content === "string" ? [{ type: "text" as const, text: aside.message.content }] : aside.message.content) {
		if (block.type === "text") content.push(block.text);
		if (block.type === "image") images.push(block);
	}
	// Pi parses template arguments and joins them with a single space. Quote the
	// attachment as one argument so source code, tabs and newlines survive.
	if (template && content.length) {
		text = text.replace(/^(\/[^\s]+)\s+/u, "$1 ");
		const appendix = "\n\n" + content.join("\n\n");
		// Pi 1.10 treats a matching quote anywhere inside the argument as
		// its terminator, and only unescapes a backslash before that quote.
		const escaped = appendix.replaceAll('"', '\\"');
		return { message: text + ' "' + escaped + (escaped.endsWith("\\") ? "\n" : "") + '"', images };
	}
	const bareCommand = text.startsWith("/") && text.length > 1 && !/\s/u.test(text);
	const prompt = content.length && bareCommand ? text + " " : text;
	return { message: [prompt, ...content].join("\n\n"), images };
}

/** Resolve against this native session before navigation can change its history. */
export function resolvePiAttachments(chat: PiChat, attachments?: PromptAttachment[]) {
	if (!attachments?.some(attachment => attachment.nativeRef && frozenAttachmentText(attachment) === undefined)) return attachments;
	const session = chat.reader();
	return resolveNativeAttachments({ sessionManager: { getEntry(id) {
		const entry = session.getEntry(id);
		if (entry?.type !== "message" || entry.message.role !== "user") return;
		return { type: "message", message: { role: "user", content: entry.message.content } };
	} } }, attachments);
}
