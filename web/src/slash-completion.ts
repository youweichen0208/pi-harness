import type { SlashCommandInfo } from "../../server/protocol.js";

/** A new model can be active before the native effort catalog is ready. */
export function effortCommand(command: SlashCommandInfo, levels?: string[]): SlashCommandInfo {
	return { ...command, subcommands: command.subcommands?.filter(option => levels?.includes(option.name)) };
}

export interface SlashMatch {
	command: SlashCommandInfo;
	value: string;
	start: number;
	end: number;
	exact: boolean;
}

/** Replace only the token around the caret. Other arguments belong to the draft. */
export function slashMatches(commands: SlashCommandInfo[], draft: string, caret: number): SlashMatch[] {
	if (!draft.startsWith("/") || caret < 1 || caret > draft.length) return [];
	const prefix = draft.slice(0, caret);
	const pair = /^\/([^\s:]+)(?:[ \t]+|:)([^\s:]*)$/.exec(prefix);
	const head = pair && commands.find(c => c.name === pair[1] && c.subcommands?.length);
	const secondary = !!(head && pair);
	if (!secondary && /\s/.test(prefix)) return [];
	const token = secondary ? pair![2] : prefix.slice(1);
	const start = caret - token.length;
	const end = caret + (/^\S*/.exec(draft.slice(caret))?.[0].length ?? 0);
	const key = token.toLowerCase();
	const match = (command: SlashCommandInfo, value: string) => ({
		command, start, end: end + Number(draft[end] === " "), value: value + " ",
		exact: end === caret && token === value && caret === draft.length,
	});
	if (head) return (head.subcommands ?? []).filter(item => item.name.toLowerCase().startsWith(key))
		.map(item => match({ ...head, name: head.name + " " + item.name, description: item.description, descriptionEn: undefined,
			argumentHint: item.usage, argumentHintEn: undefined, unavailable: item.unavailable ?? head.unavailable }, item.name));
	const rank = (c: SlashCommandInfo) => c.name === key ? 0 : c.name === "plan" ? 1 : c.name === "plan-review" ? 2 : 3;
	return commands.filter(command => {
		const name = command.name.toLowerCase();
		return name.startsWith(key) || name.slice(name.indexOf(":") + 1).startsWith(key);
	}).sort((a,b) => rank(a) - rank(b)).map(command => match(command, command.name));
}
