import { describe, expect, it } from "vitest";
import { projectMessage, projectModel } from "../../server/omp/presentation.js";
import { bindMessageAudio, readMessageAudio, restoreQueue } from "../../server/omp/message-audio.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveOmpAttachments } from "../../server/omp/attachments.js";
import { buildAttachmentMessages } from "../../server/attachments.js";
import { saveUpload } from "../../server/uploads.js";
import { uploadAudioType, uploadFileName } from "../../server/upload-types.js";
import { collectQuestionAttachments } from "../../web/src/question-attachments.js";
import type { UiAudioBlock } from "../../server/protocol.js";

const clip = { type: "audio", data: Buffer.from("audio fixture bytes").toString("base64"), mimeType: "audio/wav",
	durationSeconds: 1.5, sampleRate: 16000, format: "wav", sourcePath: "/private/recording.wav" };

describe("OMP audio messages", () => {
	it("preserves user and tool clips in order without exposing bytes or native paths in snapshots", () => {
		for (const role of ["user", "toolResult"]) {
			const message = projectMessage({ role, timestamp: 1, content: [clip, { type: "text", text: "caption" }, clip] }, 0)!;
			expect(message.content).toMatchObject([{ type: "audio", mimeType: "audio/wav", durationSeconds: 1.5, sampleRate: 16000, size: 19 },
				{ type: "text", text: "caption" }, { type: "audio" }]);
			expect(JSON.stringify(message)).not.toContain(clip.sourcePath);
			expect(JSON.stringify(message)).not.toContain(clip.data);
		}
	});
	it("normalizes audio aliases and keeps recognized files available for download", () => {
		const content = ["audio/x-wav", "Audio/M4A", "audio/ogg; codecs=opus", "audio/x-ms-wma"].map(mimeType => ({ ...clip, mimeType }));
		expect(projectMessage({ role: "toolResult", content }, 0)?.content.map(b => (b as UiAudioBlock).mimeType))
			.toEqual(["audio/wav", "audio/mp4", "audio/ogg", "audio/x-ms-wma"]);
	});
	it("retains audio file types through path-only history without relabeling ordinary videos", () => {
		expect(uploadFileName("capture.webm", "video/webm")).toBe("capture.webm");
		expect(uploadAudioType("capture.webm")).toBeUndefined();
		expect(uploadAudioType("voice.AIF")).toBe("audio/aiff");
		const webm = uploadFileName("capture.webm", "audio/webm;codecs=opus");
		expect(uploadAudioType(webm)).toBe("audio/webm");
		expect(uploadFileName(webm, "audio/webm")).toBe(webm);
		const longName = uploadFileName("x".repeat(120) + ".wav");
		expect(longName).toHaveLength(80);
		expect(uploadAudioType(longName)).toBe("audio/wav");
	});
	it("recalls native queue clips as distinct client uploads alongside text and images", async () => {
		const root = await mkdtemp(join(tmpdir(), "omp-audio-"));
		try {
			const image = { data: "abc", mimeType: "image/png" };
			const restored = restoreQueue({ steering: [{ text: "first", images: [image], audios: [clip] }],
				followUp: [{ text: "second", audios: [clip, { ...clip, data: "!" }] }] }, "client", root);
			expect(restored).toMatchObject({ text: "first\n\nsecond", images: [image], omittedAudio: 1 });
			expect(restored.attachments).toHaveLength(2);
			expect(restored.attachments[0].uploadPath).not.toBe(restored.attachments[1].uploadPath);
			for (const attachment of restored.attachments) {
				expect(attachment.uploadPath).toContain(join(root, "uploads", "client"));
				expect((await readFile(attachment.uploadPath!)).toString("base64")).toBe(clip.data);
			}
			expect(JSON.stringify(restored)).not.toContain(clip.data);
		} finally { await rm(root, { recursive: true, force: true }); }
	});
	it("recalls a Web upload as an attachment without erasing adjacent text, images or workspace paths", async () => {
		const root = await mkdtemp(join(tmpdir(), "omp-audio-queue-"));
		try {
			const { abs } = saveUpload("owner", "clip.wav", Buffer.from("fixture"), root);
			const other = saveUpload("different", "other.wav", Buffer.from("unrelated"), root);
			const folder = '<folder path="src" />';
			const clipRef = `<file path="${abs.replaceAll("\\", "/")}" size="7" />`;
			const otherRef = `<file path="${other.abs.replaceAll("\\", "/")}" size="9" />`;
			const first = ["please listen", folder, clipRef].join("\n\n");
			const result = restoreQueue({ steering: [{ text: first }], followUp: [{ text: otherRef }] }, "owner", root);
			expect(result.text).toEqual(["please listen", folder, otherRef].join("\n\n"));
			expect(result.attachments).toEqual([{ path: "", name: "clip.wav", mimeType: "audio/wav", uploadPath: abs }]);
			const only = restoreQueue({ followUp: [{ text: clipRef }] }, "owner", root);
			expect(only.text).toBe("");
			expect(only.attachments).toHaveLength(1);
		} finally { await rm(root, { recursive: true, force: true }); }
	});
	it("reports malformed, unsupported and oversized clips without silently dropping them", () => {
		const content = [{ ...clip, data: "!!" }, { ...clip, mimeType: "text/html" }, { ...clip, data: "A".repeat(28 * 1024 * 1024) }];
		expect(projectMessage({ role: "user", content }, 0)?.content).toMatchObject([
			{ type: "audio", unavailable: "invalid" }, { type: "audio", unavailable: "format" }, { type: "audio", unavailable: "size" },
		]);
	});
	it("keeps small uploaded audio as a playable file reference, never a text excerpt or another client's file", async () => {
		const root = await mkdtemp(join(tmpdir(), "omp-upload-"));
		const previous = process.env.PI_WEB_DATA_DIR;
		process.env.PI_WEB_DATA_DIR = root;
		try {
			const ctx = { cwd: root, clientId: "owner", emit: () => {} };
			const [aside] = await buildAttachmentMessages(ctx, [{ path: "", name: "clip.wav", fileData: clip.data, mimeType: clip.mimeType }]);
			expect(aside.message.details?.mode).toBe("reference");
			const other = saveUpload("different", "private.wav", Buffer.from("private"), root);
			const content = (aside.message.content as { text: string }[])[0].text + `\n\n<file path="${other.abs}" size="7" />`;
			const message = projectMessage({ role: "user", timestamp: 1, content }, 0, "entry")!;
			bindMessageAudio(message, "owner", "conversation", root);
			const blocks = message.content.filter(b => b.type === "audio") as UiAudioBlock[];
			expect(blocks).toHaveLength(1);
			const state = { clientId: "owner", conversationId: "conversation", messages: [message] };
			expect((await readMessageAudio(state, blocks[0].audioRef!)).bytes.toString("base64")).toBe(clip.data);
			expect(collectQuestionAttachments([message]).get(message.id)).toHaveLength(2);
		} finally {
			if (previous === undefined) delete process.env.PI_WEB_DATA_DIR;
			else process.env.PI_WEB_DATA_DIR = previous;
			await rm(root, { recursive: true, force: true });
		}
	});
	it("projects the actual model's audio input capability independently of vision", () => {
		const model = { id: "demo", provider: "test", contextWindow: 4096, maxTokens: 1024 };
		expect(projectModel({ ...model, input: ["text", "audio"] })).toMatchObject({ vision: false, audio: true });
		expect(projectModel({ ...model, input: ["text", "image"] })?.audio).toBeFalsy();
	});
	it("recovers audio from the originating conversation and message only, including edit and re-ask", async () => {
		const message = projectMessage({ role: "user", timestamp: 42, content: [clip] }, 0)!;
		bindMessageAudio(message, "client", "conversation");
		const audio = message.content[0] as UiAudioBlock;
		const ref = audio.audioRef!;
		expect(new URL(audio.url!, "http://localhost").searchParams.get("messageId")).toBe(message.id);
		const state = { clientId: "client", conversationId: "conversation", messages: [message] };
		expect((await readMessageAudio(state, ref)).bytes.toString("base64")).toBe(clip.data);
		await expect(readMessageAudio({ ...state, conversationId: "another" }, ref)).rejects.toThrow();
		await expect(readMessageAudio({ ...state, clientId: "other" }, ref)).rejects.toThrow();
		await expect(readMessageAudio(state, { ...ref, messageId: "other" })).rejects.toThrow();
		await expect(readMessageAudio({ ...state, messages: [] }, ref)).rejects.toThrow();
		const attachments = collectQuestionAttachments([message]).get(message.id);
		expect(attachments).toMatchObject([{ audioRef: ref, name: audio.name }]);
		const command = async () => { throw Error("Should not fetch audio from the session tree"); };
		expect(await resolveOmpAttachments({ state, command }, attachments)).toMatchObject([{ name: audio.name, fileData: clip.data }]);
		await expect(resolveOmpAttachments({ state: { ...state, messages: [] }, command }, attachments)).rejects.toThrow();
	});
});
