import { createHash } from "node:crypto";
import type { TreeFilterMode, UiTreeNode } from "../protocol.js";
import { isRecord } from "./framing.js";
import { nativeEntryMessage } from "./native-messages.js";
import type { OmpChat } from "./chat.js";

function content(entry: Record<string, unknown>): string {
	const message = nativeEntryMessage(entry);
	if (isRecord(message)) {
		if (typeof message.content === "string") return message.content;
		if (Array.isArray(message.content)) return message.content.flatMap(b => isRecord(b) && typeof (b.text ?? b.thinking ?? b.name) === "string" ? [b.text ?? b.thinking ?? b.name] : []).join("\n");
	}
	return String(entry.summary ?? entry.label ?? entry.type ?? "");
}
export async function readTree(chat: OmpChat, filter: TreeFilterMode = "default", query = "") {
	const { data } = await chat.command("get_entries");
	if (!isRecord(data) || !Array.isArray(data.entries)) throw Error("OMP tree unavailable");
	const byId = new Map<string, Record<string, unknown>>();
	const children = new Map<string, string[]>(), labels = new Map<string,string>(), roots: string[] = [];
	const leafId = typeof data.leafId === "string" ? data.leafId : null;
	for (const e of data.entries) {
		if (!isRecord(e) || typeof e.id !== "string") continue;
		byId.set(e.id, e);
		if (e.type === "label" && typeof e.targetId === "string") labels.set(e.targetId, String(e.label ?? ""));
		if (typeof e.parentId !== "string") roots.push(e.id);
		else { const list = children.get(e.parentId) ?? []; list.push(e.id); children.set(e.parentId, list); }
	}
	const path = (id: string | null) => {
		const branch = new Set<string>();
		while (id && byId.has(id)) {
			if (branch.has(id)) throw Error("Cycle in OMP session tree");
			branch.add(id); const parent = byId.get(id)!.parentId; id = typeof parent === "string" ? parent : null;
		}
		return branch;
	};
	const active = path(leafId), revision = createHash("sha256").update(String(leafId) + ":" + data.entries.length + ":" + [...byId.keys()].at(-1)).digest("hex").slice(0,24);
	const nodes: UiTreeNode[] = [];
	const queue = roots.map(root => ({ id: root, root, visibleParentId: null as string | null, depth: 0 })).reverse();
	let truncated = false;
	while (queue.length) {
		const { id, root, visibleParentId, depth } = queue.pop()!, entry = byId.get(id)!;
		const message = nativeEntryMessage(entry);
		const role = isRecord(message) ? message.role : undefined;
		const kind: UiTreeNode["kind"] = role === "user" || role === "assistant" ? role : role === "toolResult" ? "tool" : entry.type === "branch_summary" ? "branchSummary" : entry.type === "compaction" ? "compaction" : entry.type === "label" ? "label" : "custom";
		const label = labels.get(id), raw = content(entry);
		const visible = (filter === "all" || filter === "labeled-only" && !!label || filter === "user-only" && role === "user" || filter === "no-tools" && kind !== "tool" || filter === "default" && (!!role || !!label || ["compaction","branchSummary"].includes(kind))) &&
			(!query || (raw + " " + (label ?? "")).toLowerCase().includes(query.slice(0,1000).toLowerCase()));
		const kids = children.get(id) ?? [];
		if (visible) {
			if (nodes.length === 5000) { truncated = true; break; }
			nodes.push({ id, rootId: root, parentId: typeof entry.parentId === "string" ? entry.parentId : null, visibleParentId, depth, kind, label,
				timestamp: typeof entry.timestamp === "number" ? entry.timestamp : Date.parse(String(entry.timestamp)) || 0,
				preview: raw.slice(0,300), onActivePath: active.has(id), childCount: kids.length, isLeaf: !kids.length, toolName: isRecord(message) && typeof message.toolName === "string" ? message.toolName : undefined });
		}
		for (let i = kids.length - 1; i >= 0; i--) queue.push({ id: kids[i], root, visibleParentId: visible ? id : visibleParentId, depth: depth + Number(visible) });
	}
	return { byId, nodes, path, active, revision, leafId, truncated, content };
}
