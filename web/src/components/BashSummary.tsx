import { splitCommandChain } from "../bash-steps";

/** Display only. Execution, copy, and the source disclosure use the original string. */
export function shellActionLabel(command: string, description?: string) {
	if (description?.trim() && description.trim() !== command.trim()) return description;
	const parts = splitCommandChain(command);
	const actions = parts.slice(0, 4).map(part => {
		const words = part.match(/^\s*([\w./-]+)(?:\s+([\w-]+))?/);
		const program = words?.[1].split("/").at(-1);
		if (!program) return "Shell";
		return ["git", "npm", "pnpm", "cargo", "bash_task"].includes(program) && words?.[2] ? `${program} ${words[2]}` : program;
	});
	return (actions.join(" → ") || "Shell") + (parts.length > 4 ? ` +${parts.length - 4}` : "");
}

export function BashSummary({ command, description }: { command: string; description?: string }) {
	const label = shellActionLabel(command, description);
	return <span title={label}>{label}</span>;
}
