/** OMP projects a skill invocation to the draft its author submitted. */
export function leadingSkill(text: string): { name: string; args: string } | undefined {
	const match = /^\s*\/skill:([^\s]+)(?:\s+([\s\S]*))?$/.exec(text);
	if (match) return { name: match[1], args: match[2]?.trim() ?? "" };
}

export function skillAwarePreview(text: string): string {
	const preview = text.replace(/\s+/g, " ").trim();
	const skill = leadingSkill(preview);
	if (!skill) return preview;
	return skill.args ? `skill:${skill.name} · ${skill.args}` : `skill:${skill.name}`;
}

export function queuedMessagePreview(text: string): string {
	return leadingSkill(text) ? skillAwarePreview(text) : text;
}
