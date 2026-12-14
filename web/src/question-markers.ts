import type { UiMessage } from "../../server/protocol.js";
import { leadingSkill } from "./skill-block.js";

/** Attached files travel inside the prompt as `<file path="…">` blocks or `<file path="…" />` references. */
const FILE_BLOCK = /<(?:file|folder) path="([^"<>]+)"[^>]*?(?:\/>|>[\s\S]*?<\/file>)/g;

/** Keep attachment contents out of navigation titles and their accessible names. */
export function userPreviewParts(message: UiMessage): { skill?: string; text: string; files: string[] } {
	const raw = message.questionText ?? message.content.map(block => block.type === "text" && typeof block.text === "string" ? block.text : "").join("\n");
	const files = [...raw.matchAll(FILE_BLOCK)].map(match => match[1].split(/[\\/]/).filter(Boolean).at(-1) ?? match[1]);
	for (const attachment of message.userAttachments ?? []) {
		const name = attachment.path.split(/[\\/]/).filter(Boolean).at(-1) ?? attachment.path;
		if (!files.includes(name)) files.push(name);
	}
	const stripped = raw.replace(FILE_BLOCK, " ");
	const skill = leadingSkill(stripped);
	const text = questionPreviewText(skill ? skill.args : stripped);
	return { ...(skill ? { skill: skill.name } : {}), text, files };
}

export function questionTitle(message: UiMessage): string {
	const { skill, text, files } = userPreviewParts(message);
	return [skill && "skill:" + skill, text, ...files].filter(Boolean).join(" · ");
}

export function questionPreviewText(text: string): string {
	return text.trim().replace(/^\d+(?:\.(?!\d)|[)、．])\s*/, "").replace(/\s+/g, " ")
		.replace(/`+([^`]+)`+/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_match, bold, underline) => bold ?? underline)
		.replace(/\*([^*]+)\*/g, "$1")
		.replace(/^#{1,6}\s+/, "");
}

/** Merge marks that would visually overlap on the question rail. */
export function clusterQuestionMarkers(
	markers: readonly { id: string; position: number }[],
	railHeight: number,
	minGapPx = 32,
): { ids: string[]; position: number }[] {
	const groups: { ids: string[]; positions: number[] }[] = [];
	for (const marker of [...markers].sort((a, b) => a.position - b.position)) {
		const previous = groups.at(-1);
		if (previous && (marker.position - previous.positions.at(-1)!) * railHeight < minGapPx) {
			previous.ids.push(marker.id);
			previous.positions.push(marker.position);
		} else groups.push({ ids: [marker.id], positions: [marker.position] });
	}
	return groups.map(({ ids, positions }) => ({ ids, position: positions.reduce((sum, value) => sum + value, 0) / positions.length }));
}
