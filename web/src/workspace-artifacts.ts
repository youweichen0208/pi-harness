import type { ReviewTurn } from "./changes.js";

export interface WorkspaceArtifact {
	kind: "plan" | "local" | "file";
	path: string;
	title: string;
}

// Use the same confirmed edits as Review. A read, a shell argument or a failed
// write alone is not evidence that the conversation produced a document.
const documentFile = /\.(?:md|markdown|mdx|txt|html?|csv|svg|pdf|png|jpe?g|webp|gif|ipynb)$/i;
const localText = /\.(?:md|markdown|mdx|txt|html?|csv|svg|ipynb)$/i;

export function artifactPaths(turns: readonly ReviewTurn[]) {
	const paths = new Set<string>();
	for (const turn of turns) for (const file of turn.files) {
		if (file.oldPath) paths.delete(file.oldPath);
		const path = file.path;
		paths.delete(path);
		if (file.op === "delete" || !documentFile.test(path) || /^(?:\/|~\/|[a-z][\w+.-]*:)/i.test(path)
			|| path.split("/").includes("..")) continue;
		paths.add(path);
	}
	return [...paths].reverse();
}

export function artifactTitle(path: string) {
	const name = path.split("/").at(-1) || path;
	return name.replace(/\.(?:md|markdown|mdx|txt)$/i, "").replace(/[-_]+/g, " ")
		.replace(/(^| )([a-z])/g, word => word.toUpperCase()).trim() || name;
}

export function workspaceArtifacts(files: readonly string[], local: readonly string[], plan?: { id: string; title: string }) {
	const rows: WorkspaceArtifact[] = [];
	if (plan) rows.push({ kind: "plan", path: plan.id, title: plan.title || "PLAN.md" });
	for (const path of local) {
		// PLAN.md is already represented by the live, editable review.
		if (!localText.test(path) || (plan && path === "PLAN.md")) continue;
		rows.push({ kind: "local", path, title: artifactTitle(path) });
	}
	for (const path of files) rows.push({ kind: "file", path, title: artifactTitle(path) });
	return rows;
}
