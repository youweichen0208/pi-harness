import type { Paragraph, Parent, Root } from "mdast";

const constraintLabel = /^(?:系统限制(?:说明)?|工具限制|执行环境限制|system limitations?|tool limitations?)[:：]?$/i;
const constraintStart = /(?:系统限制(?:说明)?|工具限制|执行环境限制|system limitations?|tool limitations?)\s*[:：]|我(?:没找到|没有找到|无法使用|未能使用)(?:可用的)?(?:子代理|子智能体)|(?:另一个|另一)会话[^。！？\n]{0,64}(?:仍在|正在)(?:进行|修改|改动|写入)|I (?:could not|couldn't|was unable to) (?:use|find) (?:an? available |any )?(?:subagents?|sub-agents?)/i;

function note(children: Paragraph["children"]): Paragraph {
	return { type: "paragraph", data: { hName: "aside", hProperties: { className: ["report-context-note"] } }, children };
}

/** Keep Markdown children intact, including paths, links and inline code. */
function splitConstraint(node: Paragraph): Paragraph[] {
	const first = node.children[0];
	if (first?.type === "strong" && first.children.length === 1 && first.children[0].type === "text" && constraintLabel.test(first.children[0].value.trim())) {
		return [note(node.children)];
	}
	for (const [i, part] of node.children.entries()) {
		if (part.type !== "text") continue;
		const match = constraintStart.exec(part.value);
		if (!match) continue;
		const prefix = part.value.slice(0, match.index);
		if (prefix.trim() ? !/[。！？.!?：:\n]\s*$/.test(prefix) : i > 0) continue;
		const before = node.children.slice(0, i);
		if (prefix) before.push({ type: "text", value: prefix });
		const context = note([{ type: "text", value: part.value.slice(match.index) }, ...node.children.slice(i + 1)]);
		return before.length ? [{ type: "paragraph", children: before }, context] : [context];
	}
	return [node];
}

export function remarkReportContext() {
	const format = (parent: Parent) => {
		parent.children = parent.children.flatMap((node): Parent["children"] => {
			if (node.type === "paragraph") return splitConstraint(node);
			if (node.type === "list" || node.type === "listItem") format(node);
			return [node];
		});
	};
	return (tree: Root) => format(tree);
}
