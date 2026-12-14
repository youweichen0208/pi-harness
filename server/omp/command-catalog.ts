import type { SlashCommandInfo, SlashSubcommand } from "../protocol.js";
import { isRecord } from "./framing.js";

type Supplement = Omit<SlashCommandInfo, "source"> & { route: NonNullable<SlashCommandInfo["route"]> };
function sub(name: string, description: string, usage?: string, unavailable?: SlashSubcommand["unavailable"]): SlashSubcommand {
	return { name, description, usage, unavailable };
}
function command(route: Supplement["route"], name: string, description: string, descriptionEn: string, argumentHint?: string, subcommands?: SlashSubcommand[], alias?: string): Supplement {
	return { name, route, description, descriptionEn, argumentHint, subcommands, aliases: alias ? [alias] : undefined,
		unavailable: route === "terminal" ? "terminal" : undefined };
}

/** The handleTui-only entries in the locked release's builtin-registry.
 * The RPC catalog remains authoritative for all live commands and aliases.
 * Updating this list requires the locked-binary and command inventory tests. */
export const supplementalCommands: readonly Supplement[] = [
	command("interactive", "plan", "进入或退出计划模式", "Plan before executing", "[prompt]"),
	command("interactive", "plan-review", "重新审阅当前计划", "Review the latest plan"),
	command("interactive", "precise", "发现遗漏时自动继续执行", "Continue when OMP detects incomplete work", "[prompt]"),
	command("interactive", "vibe", "使用常驻执行代理", "Direct persistent workers", "[prompt]"),
	command("workbench", "goal", "管理自主执行目标", "Manage the session goal", "[objective]", [
		sub("set", "Set or replace the goal", "<objective>"), sub("show", "Show the current goal"),
		sub("pause", "Pause the goal"), sub("resume", "Resume the goal"), sub("drop", "Drop the goal"),
		sub("budget", "Adjust the token budget", "<N|off>"),
	]),
	command("interactive", "guided-goal", "通过问答设定目标", "Define a goal through an interview", "[objective]"),
	command("interactive", "loop", "重复执行提示，支持次数、时长和条件", "Repeat a prompt until a limit or condition", "[count|duration] [--while|--until '<cmd>'] [prompt]"),
	command("workbench", "queue", "排在当前任务之后发送", "Send a follow-up after the current turn", "<message>"),
	command("interactive", "collab", "共享当前对话", "Share this session", "[start|view|list|stop|status] [relayUrl]", [
		sub("view", "Share for viewing only"), sub("list", "List local hosts"), sub("status", "Show participants and link"), sub("stop", "Stop sharing"),
	]),
	command("interactive", "join", "加入共享对话", "Join a shared session", "<invite>"),
	command("interactive", "leave", "离开共享对话", "Leave the shared session"),
	command("interactive", "schedule", "定时发送消息", "Schedule a prompt", "<time> <prompt>", [
		sub("list", "List scheduled prompts"), sub("cancel", "Cancel scheduled prompts", "<id|all>"),
	]),
	command("interactive", "pause", "暂停或继续所有代理", "Pause or resume all agents"),
	command("interactive", "tan", "启动独立后台任务", "Start a background tangent", "<prompt>"),
	command("interactive", "omfg", "从反馈生成行为规则", "Turn feedback into a rule", "<feedback>"),
	command("interactive", "cleanse", "检查并修复项目诊断", "Find and fix project diagnostics"),
	command("interactive", "agents", "配置代理和模型", "Configure agents and models"),
	command("interactive", "extensions", "管理 OMP 扩展", "Manage OMP extensions", undefined, undefined, "status"),
	command("interactive", "skills", "搜索和管理技能", "Search and manage registry skills", undefined, [
		sub("search", "Search the skill registry", "<query>"), sub("install", "Install skills", "<@scope/name[@range]>… [--global]"),
		sub("installed", "List installed skills"), sub("update", "Update installed skills", "[@scope/name…] [--global]"),
		sub("learned", "Review learned skills"), sub("forget", "Delete a learned skill", "<name>"),
	]),
	command("interactive", "secrets", "管理已保存的密钥", "Manage saved and session secrets", undefined, [
		sub("list", "List secret names"), sub("add", "Use a private terminal input", undefined, "private"),
		sub("rm", "Remove a secret by name or number", "<name>|#<n>"),
	]),
	command("workbench", "btw", "旁问或查看旁问记录", "Ask a side question or browse history", "[question]"),
	command("workbench", "hub", "查看子代理", "Open the agent hub", undefined, undefined, "subagents"),
	command("workbench", "clear", "清空上下文并保留对话", "Clear the context and keep this session"),
	command("workbench", "live", "打开实时语音", "Open live voice"),
	command("workbench", "login", "登录模型提供方", "Sign in to a provider", "[provider]"),
	command("workbench", "logout", "退出提供方账号", "Sign out of a provider", "[provider]"),
	command("workbench", "new", "新建对话", "Start a new conversation"),
	command("workbench", "resume", "选择已有对话", "Resume another conversation"),
	command("workbench", "delete", "删除当前对话", "Delete this conversation"),
	command("workbench", "branch", "从历史消息重新提问", "Branch before a user message", undefined, undefined, "rewind"),
	command("workbench", "fork", "派生会话", "Fork this session", undefined, [
		sub("pane", "Fork into another pane", undefined, "multiplexer"), sub("window", "Fork into another window", undefined, "multiplexer"),
		sub("tab", "Alias for window", undefined, "multiplexer"),
	]),
	command("workbench", "tree", "查看会话树", "Browse the session tree"),
	command("workbench", "copy", "复制最近的回答、代码、命令、链接或会话目录", "Copy the latest answer, code, command, link or local path", "[code|cmd|link|local]"),
	command("workbench", "git", "查看 Git 改动", "Open Git changes"),
	command("workbench", "settings", "打开设置", "Open settings"),
	command("workbench", "setup", "配置模型提供方", "Configure providers", undefined, [sub("providers", "Configure providers")], "providers"),
	command("workbench", "hotkeys", "显示聊天快捷键", "Show chat shortcuts"),
	command("workbench", "open", "打开最近的链接", "Open the last link"),
	command("workbench", "local", "查看当前会话的本地文件", "Browse session files", "[name]"),
	command("interactive", "debug", "选择诊断操作", "Choose a diagnostic", undefined, [
		sub("open-artifacts", "Open the artifact directory", undefined, "terminal"), sub("performance", "Record a performance report", undefined, "terminal"),
		sub("work", "Open the work profile", undefined, "terminal"), sub("dump", "Bundle session diagnostics", undefined, "private"),
		sub("memory", "Create a memory report", undefined, "private"), sub("logs", "Read raw logs", undefined, "private"),
		sub("system", "Show system information"), sub("terminal", "Show terminal information", undefined, "terminal"),
		sub("protocols", "Test terminal protocols", undefined, "terminal"), sub("request", "Inspect raw requests", undefined, "private"),
		sub("raw-sse", "Inspect raw streams", undefined, "private"), sub("remote-debugger", "Start remote debugging", undefined, "private"),
		sub("transcript", "Export terminal transcript", undefined, "terminal"), sub("clear-cache", "Remove old cached tool outputs"),
	]),
	command("terminal", "record", "录制终端屏幕", "Record the terminal screen"),
	command("terminal", "exit", "退出终端应用", "Exit the terminal application"),
	command("terminal", "restart", "重启终端应用", "Restart the terminal application"),
	command("terminal", "quit", "退出终端应用", "Quit the terminal application", undefined, undefined, "q"),
];

function rows(command: SlashCommandInfo): SlashCommandInfo[] {
	return [command, ...(command.aliases ?? []).map(name => ({ ...command, name, canonical: command.name }))];
}

export function commandCatalog(data: unknown, ordinary: boolean): SlashCommandInfo[] {
	if (!Array.isArray(data)) return [];
	const commands: SlashCommandInfo[] = [];
	const names = new Set<string>();
	function add(entry: SlashCommandInfo) {
		for (const item of rows(entry)) {
			if (names.has(item.name)) continue;
			names.add(item.name);
			commands.push(item);
		}
	}
	for (const entry of data) {
		if (!isRecord(entry) || typeof entry.name !== "string") continue;
		const source = entry.source === "builtin" || entry.source === "skill" || entry.source === "extension" ? entry.source : "prompt";
		const subcommands = Array.isArray(entry.subcommands) ? entry.subcommands.flatMap(item =>
			isRecord(item) && typeof item.name === "string" ? [sub(item.name,
				typeof item.description === "string" ? item.description : "", typeof item.usage === "string" ? item.usage : undefined)] : []) : undefined;
		add({ name: entry.name, source, subcommands,
			nativeSource: entry.source === "custom" || entry.source === "file" || entry.source === "mcp_prompt" ? entry.source : undefined,
			aliases: Array.isArray(entry.aliases) ? entry.aliases.filter((v): v is string => typeof v === "string") : undefined,
			description: typeof entry.description === "string" ? entry.description : undefined,
			argumentHint: isRecord(entry.input) && typeof entry.input.hint === "string" ? entry.input.hint : undefined });
	}
	if (ordinary) for (const command of supplementalCommands) add({ ...command, source: "builtin" });
	return commands;
}

export function lookupCommand(commands: SlashCommandInfo[], token: string) {
	return commands.find(c => c.name === token) ?? commands.find(c => c.source === "builtin" && token.startsWith(c.name + ":"));
}
