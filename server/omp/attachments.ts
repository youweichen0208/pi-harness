import type { PromptAttachment } from "../protocol.js";
import { frozenAttachmentText, resolveNativeAttachments } from "../user-attachments.js";
import { isRecord } from "./framing.js";
import type { AttachmentMessage } from "../attachments.js";
import { nativeEntryMessage, skillUserDraft } from "./native-messages.js";
import { readMessageAudio, type AudioState } from "./message-audio.js";

export function composeOmpPrompt(text: string, asides: { message: AttachmentMessage }[], template = false) {
	const images: { type: "image"; data: string; mimeType: string }[] = [];
	const content: string[] = [];
	for (const aside of asides) for (const block of typeof aside.message.content === "string" ? [{ type: "text" as const, text: aside.message.content }] : aside.message.content) {
		if (block.type === "text") content.push(block.text);
		if (block.type === "image") images.push(block);
	}
	// OMP parses template arguments and joins them with a single space. Quote the
	// attachment as one argument so source code, tabs and newlines survive.
	if (template && content.length) {
		text = text.replace(/^(\/[^\s]+)\s+/u, "$1 ");
		const appendix = "\n\n" + content.join("\n\n");
		const quote = ['"', "'"].find(q => !appendix.includes(q + " ") && !appendix.includes(q + "\t"));
		if (quote) return { message: text + " " + quote + appendix + quote, images };
		// Split at existing spaces only. OMP's argument join restores that separator.
		const parts = appendix.split(/ (?=[^ ])/u);
		const quoted = parts.map(part => {
			const q = ['"', "'"].find(q => !part.includes(q + " ") && !part.includes(q + "\t"));
			if (!q) throw Error("This attachment cannot be represented losslessly in OMP template arguments. Send it with a regular message.");
			return q + part + q;
		});
		return { message: text + " " + quoted.join(" "), images };
	}
	const bareCommand = text.startsWith("/") && text.length > 1 && !/\s/u.test(text);
	const prompt = content.length && bareCommand ? text + " " : text;
	return { message: [prompt, ...content].join("\n\n"), images };
}

/** Resolve against this native session before navigation can change its history. */
export async function resolveOmpAttachments(session: { state?: AudioState; command(name: string): Promise<{ data?: unknown }> }, attachments?: PromptAttachment[]): Promise<PromptAttachment[] | undefined> {
	if (attachments?.some(a => a.audioRef)) {
		attachments = await Promise.all(attachments.map(async attachment => {
			if (!attachment.audioRef) return attachment;
			if (!session.state) throw Error("Audio requires a conversation");
			const { name, mimeType, bytes, uploadPath } = await readMessageAudio(session.state, attachment.audioRef);
			return { path: "", name, mimeType, size: bytes.length, ...(uploadPath ? { uploadPath } : { fileData: bytes.toString("base64") }) };
		}));
	}
	if (!attachments?.some(attachment => attachment.nativeRef && frozenAttachmentText(attachment) === undefined)) return attachments;
	const response = await session.command("get_entries");
	if (!isRecord(response.data) || !Array.isArray(response.data.entries)) throw Error("Native attachment history unavailable");
	const entries = new Map(response.data.entries.flatMap(entry => isRecord(entry) && typeof entry.id === "string" ? [[entry.id, entry] as const] : []));
	return resolveNativeAttachments({ sessionManager: { getEntry(id) {
		const entry = entries.get(id);
		const message = nativeEntryMessage(entry);
		if (!entry || typeof entry.type !== "string" || !isRecord(message) || typeof message.role !== "string") return;
		const draft = skillUserDraft(message);
		if (draft !== undefined) return { type: "message", message: { role: "user", content: draft } };
		return { type: entry.type, message: { role: message.role, content: message.content,
			...(typeof message.customType === "string" ? { customType: message.customType } : {}) } };
	} } }, attachments);
}
