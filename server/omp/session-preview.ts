import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MAX_PREVIEW_BYTES } from "../files-service.js";
import { decodeText, looksLikeText } from "../text-sniff.js";
import { unified } from "unified";
import remarkParse from "remark-parse";
import type { RootContent } from "mdast";
import type { UiMessage, UiToolDetails } from "../protocol.js";
import { isRecord } from "./framing.js";

const markdown = unified().use(remarkParse);

export function messageText(message?: UiMessage) {
	return message?.content.flatMap(block => block.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
}

function webLink(candidate: string) {
	if (candidate.length > 4096 || !/^https?:\/\//i.test(candidate)) return;
	try {
		const link = new URL(candidate);
		if (!link.username && !link.password) return link.href;
	} catch { /* Skip malformed links. */ }
}

function markdownTarget(nodes: RootContent[], target: "code" | "link"): string | undefined {
	for (let i = nodes.length - 1; i >= 0; i--) {
		const node = nodes[i];
		if (node.type === "link" && target === "link") {
			const href = webLink(node.url);
			if (href) return href;
		} else if (node.type === "text" && target === "link") {
			for (const url of node.value.match(/https?:\/\/[^\s<>"'`]+/gi)?.reverse() ?? []) {
				const href = webLink(url.replace(/[.,!?)\]}。，！？]+$/, ""));
				if (href) return href;
			}
		} else if (node.type === "code" && target === "code" && node.value.trim()) return node.value;
		else if ("children" in node) {
			const match = markdownTarget(node.children, target);
			if (match) return match;
		}
	}
}

/** Copy from completed, visible assistant output only. No command execution. */
export function lastConversationTarget(messages: UiMessage[], target: "code" | "link" | "cmd") {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role !== "assistant") continue;
		if (target === "cmd") {
			for (let j = message.content.length - 1; j >= 0; j--) {
				const block = message.content[j];
				if (block.type !== "toolCall" || block.argumentsTruncated || typeof block.argumentsText !== "string") continue;
				try {
					const args: unknown = JSON.parse(block.argumentsText);
					if (!isRecord(args)) continue;
					if (block.name === "bash" && typeof args.command === "string" && args.command.trim()) return args.command;
					if (block.name === "eval") {
						const cells = Array.isArray(args.cells) ? args.cells : [args];
						const code = cells.filter(isRecord).map(c => c.code).filter(c => typeof c === "string" && c.trim()).join("\n\n");
						if (code) return code;
					}
				} catch { /* Ignore incomplete tool arguments. */ }
			}
		} else {
			const text = messageText(message);
			if (!text || target === "link" && !/https?:\/\//i.test(text) || target === "code" && !/\x60{3}|~{3}/.test(text)) continue;
			const match = markdownTarget(markdown.parse(text).children, target);
			if (match) return match;
		}
	}
}

/** OMP reports the absolute backing path of local:// writes. Keep the session
 * URI in tool cards, including the planning branch after a fresh approval. */
export function projectSessionPaths(message: UiMessage, directory: string, id: string) {
	if (message.role !== "toolResult" || !message.details) return;
	const details = message.details as UiToolDetails;
	for (const file of details.perFileResults ?? [details]) {
		for (const key of ["path", "sourcePath"] as const) {
			const path = file[key];
			if (!path || !isAbsolute(path)) continue;
			const [session, area, ...name] = relative(directory, path).split(sep);
			if (session.endsWith("_" + id) && area === "local" && name.length) file[key] = "local://" + name.join("/");
		}
	}
}

export async function localDirectory(directory: string, id: string, transcript?: string) {
	if (!transcript?.endsWith("_" + id + ".jsonl") || dirname(resolve(transcript)) !== resolve(directory)) return;
	const dir = join(await realpath(directory), basename(transcript, ".jsonl"));
	const root = join(dir, "local");
	if ((await lstat(dir)).isDirectory() && (await lstat(root)).isDirectory() && await realpath(root) === root) return root;
}

/** Only the active native session's local:// text files are previewable.
 * Never pass a client path to the system editor or to the workspace file API. */
export async function previewLocalFile(directory: string, id: string, transcript?: string, requested?: string) {
	const unavailable = { unavailable: true };
	if (!transcript) return requested ? unavailable : { files: [] };
	try {
		const root = await localDirectory(directory, id, transcript);
		if (!root) return unavailable;
		const valid = (part: string) => !!part && part !== "." && part !== ".." && !/[\x00-\x1f\\/:]/.test(part);
		const name = requested?.replace(/^local:\/\//, "");
		if (name) {
			const parts = name.split("/");
			if (name.length > 1024 || parts.length > 16 || !parts.every(valid)) return unavailable;
			const path = join(root, ...parts);
			const stat = await lstat(path);
			if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_PREVIEW_BYTES || await realpath(path) !== path) return unavailable;
			const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
			try {
				const current = await handle.stat();
				if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev || current.nlink !== 1 || current.size > MAX_PREVIEW_BYTES) return unavailable;
				const buffer = Buffer.alloc(current.size);
				const { bytesRead } = await handle.read(buffer);
				if (bytesRead !== current.size || !looksLikeText(buffer)) return unavailable;
				return { name, text: decodeText(buffer) };
			} finally { await handle.close(); }
		}
		const files: string[] = [];
		let remaining = 1000;
		const visit = async (prefix: string, depth: number): Promise<void> => {
			const path = resolve(root, prefix);
			if (depth > 16 || await realpath(path) !== path) return;
			for await (const entry of await opendir(path)) {
				if (--remaining < 0 || files.length >= 250) break;
				if (!valid(entry.name)) continue;
				const relative = prefix + entry.name;
				if (entry.isDirectory()) await visit(relative + "/", depth + 1);
				else if (entry.isFile()) files.push(relative);
			}
		};
		await visit("", 1);
		return { files: files.sort() };
	} catch (error) {
		return !requested && (error as NodeJS.ErrnoException).code === "ENOENT" ? { files: [] } : unavailable;
	}
}
