import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { AudioReference, PromptAttachment, UiAudioBlock, UiMessage, UiState } from "../protocol.js";
import { saveUpload, uploadsRoot } from "../uploads.js";
import { audioFormat, MAX_UPLOAD_BYTES, uploadAudioType, uploadFileName } from "../upload-types.js";
import { parseUserAttachments } from "../user-attachments.js";
import { isRecord } from "./framing.js";

// The lifetime is that of the projected message. No global id lookup or native sourcePath access.
type Source = { id: string; clientId?: string } & ({ bytes: Buffer } | { path: string; root: string });
const sources = new WeakMap<UiAudioBlock, Source>();

export function nativeAudio(value: Record<string, unknown>): UiAudioBlock {
	const unavailable = (reason: UiAudioBlock["unavailable"]): UiAudioBlock =>
		({ type: "audio", name: "audio", mimeType: "", unavailable: reason });
	const audio = audioFormat(value.mimeType);
	if (!audio) return unavailable("format");
	const { mimeType, extension } = audio;
	const { data, durationSeconds, sampleRate } = value;
	if (typeof data !== "string" || !data.length) return unavailable("invalid");
	if (data.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4) return unavailable("size");
	const bytes = Buffer.from(data, "base64");
	if (bytes.length > MAX_UPLOAD_BYTES) return unavailable("size");
	if (!bytes.length || bytes.toString("base64") !== data) return unavailable("invalid");
	const id = createHash("sha256").update(mimeType).update(bytes).digest("hex");
	const block: UiAudioBlock = { type: "audio", name: `audio-${id.slice(0, 10)}.${extension}`, mimeType, size: bytes.length };
	if (typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds >= 0) block.durationSeconds = durationSeconds;
	if (typeof sampleRate === "number" && Number.isSafeInteger(sampleRate) && sampleRate > 0) block.sampleRate = sampleRate;
	sources.set(block, { id, bytes });
	return block;
}

function uploadedClip(attachment: { path: string; mode: string }, clientId: string, root: string) {
	const mimeType = uploadAudioType(attachment.path);
	if (!mimeType || attachment.mode !== "reference") return;
	const path = resolve(attachment.path);
	if (dirname(path) !== join(root, clientId) || !/^\d{13}-/.test(basename(path))) return;
	return { path, mimeType, name: basename(path).slice(14) };
}

/** A browser upload appears in RPC history as a trailing file reference.
 * Only promote files generated inside this client's private upload directory. */
function bindUploads(message: UiMessage, clientId: string, root: string) {
	const attachments = message.userAttachments ?? parseUserAttachments(message.content
		.flatMap(b => b.type === "text" && typeof b.text === "string" ? [b.text] : []).join("\n")).attachments;
	const promoted = new Set<string>();
	for (const attachment of attachments) {
		const clip = uploadedClip(attachment, clientId, root);
		if (!clip) continue;
		const { path, mimeType, name } = clip;
		const block: UiAudioBlock = { type: "audio", name, mimeType };
		sources.set(block, { path, root, id: createHash("sha256").update(path).digest("hex") });
		message.content.push(block);
		promoted.add(attachment.path);
	}
	// Replace the path card and its frozen attachment, so edit/re-ask sends the clip only once.
	if (promoted.size && message.userAttachments) message.userAttachments = message.userAttachments.filter(a => !promoted.has(a.path));
}

export function bindMessageAudio(message: UiMessage, clientId: string, conversationId: string, dataDir?: string) {
	if (message.role === "user" && message.questionText !== undefined) bindUploads(message, clientId, uploadsRoot(dataDir));
	for (const block of message.content) {
		if (block.type !== "audio") continue;
		const audio = block as UiAudioBlock;
		const source = sources.get(audio);
		if (!source) continue;
		source.clientId = clientId;
		audio.audioRef = { conversationId, messageId: message.id, id: source.id };
		audio.url = "/api/message-audio?" + new URLSearchParams({ clientId, ...audio.audioRef });
	}
}

export type AudioState = Pick<UiState, "clientId" | "conversationId" | "messages">;
export async function readMessageAudio(state: AudioState, ref: AudioReference) {
	const message = state.conversationId === ref.conversationId && state.messages.find(m => m.id === ref.messageId);
	if (message) for (const block of message.content) {
		if (block.type !== "audio") continue;
		const audio = block as UiAudioBlock;
		const source = sources.get(audio);
		if (source && source.id === ref.id && source.clientId === state.clientId) {
			const { name, mimeType } = audio;
			if ("bytes" in source) return { name, mimeType, bytes: source.bytes };
			const { path, root } = source;
			const stat = await lstat(path);
			if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UPLOAD_BYTES ||
				dirname(await realpath(path)) !== join(await realpath(root), state.clientId)) break;
			const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
			try {
				const current = await file.stat();
				if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) break;
				return { name, mimeType, bytes: await file.readFile(), uploadPath: path };
			} finally { await file.close(); }
		}
	}
	throw Error("Audio is no longer available in this conversation");
}

/** Once withdrawn, queued content is no longer part of the native transcript.
 * Persist each clip once so a reconnect can reuse the same draft receipt. */
export function restoreQueue(data: Record<string, unknown>, clientId: string, dataDir: string) {
	const items = [data.steering, data.followUp].flatMap(group => Array.isArray(group) ? group.filter(isRecord) : []);
	const images = items.flatMap(item => Array.isArray(item.images) ? item.images.flatMap(i =>
		isRecord(i) && typeof i.data === "string" && typeof i.mimeType === "string" ? [{ data: i.data, mimeType: i.mimeType }] : []) : []);
	const attachments: PromptAttachment[] = [];
	// RPC queues browser audio as a file tag. Turn only owned audio tags
	// back into chips, keeping other attachment text and user prose intact.
	const text = items.map(item => {
		const raw = String(item.text ?? "");
		if (!raw.includes("<file ")) return raw;
		const parsed = parseUserAttachments(raw);
		const kept = parsed.attachments.filter(attachment => {
			const clip = uploadedClip(attachment, clientId, uploadsRoot(dataDir));
			if (!clip) return true;
			attachments.push({ path: "", uploadPath: clip.path, name: clip.name, mimeType: clip.mimeType });
			return false;
		});
		return kept.length === parsed.attachments.length ? raw : [parsed.text, ...kept.map(a => a.raw)].filter(Boolean).join("\n\n");
	}).filter(Boolean).join("\n\n");
	let omittedAudio = 0;
	for (const item of items) for (const raw of Array.isArray(item.audios) ? item.audios : []) {
		const clip = isRecord(raw) && nativeAudio(raw);
		const source = clip && sources.get(clip);
		if (!clip || !source || !("bytes" in source)) { omittedAudio++; continue; }
		try {
			const file = saveUpload(clientId, uploadFileName(clip.name, clip.mimeType), source.bytes, dataDir);
			attachments.push({ path: "", uploadPath: file.abs, name: clip.name, mimeType: clip.mimeType, size: clip.size });
		} catch { omittedAudio++; }
	}
	return { text, images, attachments, omittedAudio };
}
