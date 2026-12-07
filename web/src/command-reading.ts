import { splitCommandChain } from "./bash-steps.js";
import { compactCommandLabel, literalCdPrefixLength } from "./bash-presentation.js";

const reviewLabels = [
	["smoke runner: which tests are aggregated", "reviewSmokeCoverage"],
	["e2e browser tests not in ci", "reviewCiBrowserTests"],
	["todo/loose-end docs/changes", "reviewPendingChanges"],
	["index.ts structure: does it do too much?", "reviewEntryStructure"],
	["clientsession 4k lines: method count & largest methods", "reviewSessionMethods"],
	["use-chat.ts reducer complexity", "reviewChatReducer"],
	["top-level sdk dep surface: which server files import pi sdk", "reviewSdkImports"],
	["i18n keys parity zh/en", "reviewLocaleParity"],
	["i18n structure", "reviewLocaleStructure"],
	["accessibility / a11y basics in web", "reviewWebAccessibility"],
	["en key count", "reviewEnglishKeys"],
	["is a11y tested at all?", "reviewAccessibilityTests"],
	["hardcoded chinese strings in web components (outside i18n)", "reviewComponentLiterals"],
	["server hardcoded zh user-facing (should be ok?)", "reviewServerLiterals"],
	["server zh messages returned as error/text to client", "reviewClientMessages"],
	["deps: unmaintained / risk", "reviewDependencyHealth"],
	["security: command execution surfaces", "reviewCommandEntryPoints"],
	["extension loading: arbitrary code exec from plugins dir", "reviewPluginExecution"],
	["html escaping in highlight paths", "reviewHighlightEscaping"],
	["bashgroup subtitlehtml source", "reviewSubtitleSource"],
] as const;
type CommandLabelKey = typeof reviewLabels[number][1] | "processSmokeTest" | "processTypecheck" | "processVitest";
const reviewHeadings = new Map<string, CommandLabelKey>(reviewLabels);

/** Read an explicit heading or a known script invocation, retaining the exact fallback. */
export function transcriptCommandLabel(command: string, t: (key: CommandLabelKey) => string): string {
	const action = command.slice(literalCdPrefixLength(command)).trim();
	const heading = /^echo[ \t]+(["'])(={2,}|═+)[ \t]+([^"'$`\\\r\n]+?)[ \t]+\2\1[ \t]*&&\s*\S/.exec(action);
	const title = heading?.[3].trim();
	if (title) {
		const key = reviewHeadings.get(title.toLowerCase().replace(/\s+/g, " "));
		return key ? t(key) : title;
	}
	if (/^node[ \t]+(?:\.\/)?tests\/run-smoke\.mjs(?:[ \t]+2>&1)?(?:[ \t]*\|[ \t]*tail[ \t]+(?:-n[ \t]+|-)[0-9]+)?$/.test(action)) return t("processSmokeTest");
	// Recognize common verification pipelines only when every shell token matches.
	const invocation = action.startsWith("(") && action.endsWith(")") ? action.slice(1, -1).trim() : action;
	if (/^npm run typecheck(?: 2>&1)?(?: \| tail -\d+)?(?:; echo "TYPECHECK_EXIT=\$\?")?$/.test(invocation)) return t("processTypecheck");
	if (/^npx vitest run(?: 2>&1)?(?: \| tail -\d+)?$/.test(invocation)) return t("processVitest");
	return command;
}

/** Conservative display inference. Never execute or rewrite the underlying shell. */
export function commandReading(command: string, english = false): { title: string; command: string; path?: string } {
	const echo = /^\s*echo\s+(["'])===\s*(.+?)\s*===\1\s*&&\s*([\s\S]+)$/.exec(command);
	const actual = echo ? echo[3] : command;
	const first = splitCommandChain(actual)[0] ?? actual;
	const sed = /^sed\s+-n\s+['"]?(\d+),(\d+)p['"]?\s+(['"]?)([^\s'";&|<>$`]+)\3(?:\s+2>\s*\/dev\/null)?\s*$/.exec(first);
	const read = /^(?:cat|head|tail)\s+(?:-n\s+\d+\s+)?(['"]?)([^\s'";&|<>$`]+)\1(?:\s+2>\s*\/dev\/null)?\s*$/.exec(first);
	const git = /^git\s+show\s+[^\s:'"`;$&|<>]+:([^\s'"`;$&|<>]+)(?:\s+2>\s*\/dev\/null)?\s*$/.exec(first);
	const path = sed?.[4] ?? read?.[2] ?? git?.[1];
	const leaf = path?.split(/[\\/]/).at(-1);
	const title = echo?.[2].trim() || (sed ? `${leaf} ${sed[1]}–${sed[2]}${english ? " lines" : " 行"}` : leaf) || compactCommandLabel(command);
	return { title, command: actual, path };
}

export function consecutiveAttempts<T>(items: T[], title: (item: T) => string): T[][] {
	const groups: T[][] = [];
	for (const item of items) {
		const previous = groups.at(-1);
		if (previous && title(previous[0]) === title(item)) previous.push(item);
		else groups.push([item]);
	}
	return groups;
}

export function isProcessNarration(text: string): boolean {
	const value = text.trim();
	return [...value].length < 40 && !/[\n#*]|(?:完成|通过|失败|结论|发现|结果|问题是|已修复)/.test(value)
		&& /^(?:(?:我|我们)(?:会|将|要)?|接下来|下一步|然后|现在|先|再|继续|让我|I'll|I will|Next,?\s|Let me)/i.test(value)
		&& /(?:检查|查看|读取|确认|验证|修改|修复|测试|实现|更新|定位|对照|check|read|inspect|test|update|verify)/i.test(value);
}
