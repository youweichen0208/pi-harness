import { createHash } from "node:crypto";
import type { TreeFilterMode, UiTreeNode } from "../protocol.js";
import { isRecord } from "./presentation.js";
import { entryMessage } from "./presentation.js";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";


function content(entry: Record<string, unknown>): string {
	const message = entryMessage(entry as unknown as SessionEntry);
	if (isRecord(message)) {
		if (typeof message.content === "string") return message.content;
		if (Array.isArray(message.content)) return message.content.flatMap(b => isRecord(b) && typeof (b.text ?? b.thinking ?? b.name) === "string" ? [b.text ?? b.thinking ?? b.name] : []).join("\n");
	}
	return String(entry.summary ?? entry.label ?? entry.type ?? "");
}
export function readTree(session: SessionManager, filter: TreeFilterMode = "default", query = "") {
	const data = { tree: session.getTree(), leafId: session.getLeafId() };
	const candidates = new Map<string, string>();
	if (filter === "user-only") {
		for (const entry of session.getEntries()) {
			if (entry.type === "message" && entry.message.role === "user") candidates.set(entry.id, content({ ...entry }));
		}
	}
	const byId = new Map<string, Record<string, unknown>>();
	const leafId = typeof data.leafId === "string" ? data.leafId : null;
	const digest = createHash("sha256").update(JSON.stringify(leafId));
	const needle = query.slice(0, 1000).toLowerCase();
	const nodes: UiTreeNode[] = [];
	type Row = { node: unknown; root?: string; visibleParentId: string | null; depth: number };
	const stack: Row[] = data.tree.map(node => ({ node, visibleParentId: null, depth: 0 })).reverse();
	let truncated = false;
	while (stack.length) {
		const row = stack.pop()!, { node, visibleParentId, depth } = row;
		if (!isRecord(node) || !isRecord(node.entry) || typeof node.entry.id !== "string" || !Array.isArray(node.children)) throw Error("Invalid Pi tree node");
		const entry = node.entry, id = node.entry.id, root = row.root ?? id;
		if (byId.has(id)) throw Error("Duplicate Pi tree node");
		byId.set(id, entry);
		const label = typeof node.label === "string" ? node.label : undefined;
		digest.update(JSON.stringify([id, entry.parentId, label]));
		const message = entryMessage(entry as unknown as SessionEntry);
		const role = isRecord(message) ? message.role : undefined;
		const kind: UiTreeNode["kind"] = role === "user" || role === "assistant" ? role : role === "toolResult" ? "tool" : entry.type === "branch_summary" ? "branchSummary" : entry.type === "compaction" ? "compaction" : entry.type === "label" ? "label" : "custom";
		const raw = candidates.get(id) ?? content(entry);
		const visible = (filter === "all" || filter === "labeled-only" && !!label || filter === "user-only" && candidates.has(id) || filter === "no-tools" && kind !== "tool" || filter === "default" && (!!role || !!label || ["compaction","branchSummary"].includes(kind))) &&
			(!needle || (raw + " " + (label ?? "")).toLowerCase().includes(needle));
		if (visible && nodes.length === 5000) truncated = true;
		else if (visible) nodes.push({ id, rootId: root, parentId: typeof entry.parentId === "string" ? entry.parentId : null, visibleParentId, depth, kind, label,
			timestamp: typeof entry.timestamp === "number" ? entry.timestamp : Date.parse(String(entry.timestamp)) || 0,
			preview: raw.slice(0, 300), onActivePath: false, childCount: node.children.length, isLeaf: !node.children.length,
			toolName: isRecord(message) && typeof message.toolName === "string" ? message.toolName : undefined });
		for (let i = node.children.length - 1; i >= 0; i--) stack.push({ node: node.children[i], root, visibleParentId: visible ? id : visibleParentId, depth: depth + Number(visible) });
	}
	const path = (id: string | null) => {
		const branch = new Set<string>();
		while (id && byId.has(id)) {
			if (branch.has(id)) throw Error("Cycle in Pi session tree");
			branch.add(id);
			const parent = byId.get(id)!.parentId;
			id = typeof parent === "string" && parent !== id ? parent : null;
		}
		return branch;
	};
	const active = path(leafId);
	for (const node of nodes) node.onActivePath = active.has(node.id);
	return { byId, nodes, path, active, revision: digest.digest("hex").slice(0, 24), leafId, truncated, content };
}
