import { unified } from "unified";
import remarkParse from "remark-parse";
import type { RootContent } from "mdast";
import type { UiMessage } from "../protocol.js";
import { isRecord } from "./presentation.js";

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
