import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { slashMatches, type SlashMatch } from "../slash-completion";
import { useI18n } from "../i18n";
import type { SlashCommandInfo } from "../types";

interface Options {
	conversationId: string;
	active: boolean;
	slashCommands: SlashCommandInfo[];
	input: RefObject<HTMLTextAreaElement>;
	text: string;
	insertDraft: (value: string, start: number, end: number) => void;
	onNotice: (level: "warning", text: string) => void;
}
const sources = {
	builtin: "slashBuiltin", extension: "slashExtension", prompt: "slashPrompt", skill: "slashSkill", plugin: "slashPlugin",
} as const;
export function useComposerChoices({ conversationId, active, text, insertDraft, input, slashCommands, onNotice }: Options) {
	const { locale, t } = useI18n();
	const [cursor, setCursor] = useState(0);
	const menuId = useId();
	const menu = useRef<HTMLDivElement>(null);
	const [dismissed, setDismissed] = useState<string>();
	const [index, setIndex] = useState(0);
	const [help, setHelp] = useState(false);
	const slash = active && text.startsWith("/") ? text : undefined;
	const query = slash || "";
	const enabled = !!query && dismissed !== text && !help;
	useEffect(() => { setIndex(0); setDismissed(undefined); }, [text, conversationId]);
	useEffect(() => { setHelp(false); }, [conversationId]);
	const items = useMemo<SlashMatch[]>(() => {
		if (!enabled) return [];
		return slashMatches(slashCommands, text, cursor);
	}, [enabled, text, cursor, slashCommands]);
	const selected = index < items.length ? index : 0;
	useEffect(() => {
		menu.current?.querySelector(".slash-item.active")?.scrollIntoView({ block: "nearest" });
	}, [selected, items]);
	const close = () => { setHelp(false); setDismissed(text); };
	function accept(choice: SlashMatch) {
		if (choice.command.unavailable) {
			onNotice("warning", t(`slashLimit_${choice.command.unavailable}`));
			return;
		}
		insertDraft(choice.value, choice.start, choice.end);
		setCursor(choice.start + choice.value.length);
		close();
	}
	function navigate(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (event.key === "Escape" && help) {
			event.preventDefault();
			event.stopPropagation();
			close();
			return true;
		}
		if (!items.length || help) return false;
		switch (event.key) {
			case "ArrowUp": case "ArrowDown":
				setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
				break;
			case "Enter": {
				const item = items[selected];
				if (item.exact) return false;
				accept(item);
				break;
			}
			case "Tab": accept(items[selected]); break;
			case "Escape": close(); break;
			default: return false;
		}
		event.preventDefault();
		event.stopPropagation();
		return true;
	}
	const describe = (c: SlashCommandInfo) => <>
		<span className="slash-name">/{c.name}</span>
		<span className={"slash-source " + c.source}>{c.nativeSource === "mcp_prompt" ? "MCP" : t(sources[c.source])}</span>
		<span className="slash-desc">{locale === "en" && c.descriptionEn ? c.descriptionEn : c.description}
			{c.unavailable && <span className="slash-limit"> · {t(`slashLimit_${c.unavailable}`)}</span>}
			{c.argumentHint && <span className="slash-hint">{locale === "en" && c.argumentHintEn ? c.argumentHintEn : c.argumentHint}</span>}
		</span>
	</>;
	const list = !help && !!items.length;
	const panel = (help || list) && <div className="composer-choices" onKeyDown={e => {
		if (e.key === "Escape") { e.preventDefault(); close(); input.current?.focus(); }
	}}>
		<header><span>{t(help ? "slashCommands" : "slashMenuHint")}</span><button type="button" onClick={() => { close(); input.current?.focus(); }} aria-label={t("close")}>Esc</button></header>
		{help ? <div className="slash-help-body">
			{!slashCommands.length && <p>{t("slashLoading")}</p>}
			{slashCommands.map(c => <div key={c.name} className="slash-help-row">{describe(c)}
				{!!c.subcommands?.length && <span className="slash-sub-list">{c.subcommands.map(s => s.name).join(" · ")}</span>}
			</div>)}
		</div> :
		<div className="slash-menu" id={menuId} role="listbox" ref={menu} aria-label={t("slashCommands")}>
			{items.map((choice, i) => <button key={i} type="button" id={menuId + "-" + i} role="option" aria-selected={i === selected}
				aria-disabled={!!choice.command.unavailable || undefined}
				className={"slash-item" + (i === selected ? " active" : "")} onMouseEnter={() => setIndex(i)}
				onMouseDown={e => e.preventDefault()} onClick={() => accept(choice)}>
				{describe(choice.command)}
			</button>)}
		</div>}
	</div>;
	return {
		panel, navigate, setCursor, showHelp: () => setHelp(true),
		controls: list ? menuId : undefined, selected: list ? menuId + "-" + selected : undefined,
	};
}
