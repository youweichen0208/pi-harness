import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { slashMatches, type SlashMatch } from "../slash-completion";
import { useI18n } from "../i18n";
import { randomUuid } from "../uuid";
import type { ClientMessage, OmpModelPickerRow, ServerMessage, SlashCommandInfo } from "../types";

interface Options {
	conversationId: string;
	active: boolean;
	roles: boolean;
	slashCommands: SlashCommandInfo[];
	input: RefObject<HTMLTextAreaElement>;
	text: string;
	insertDraft: (value: string, start: number, end: number) => void;
	onNotice: (level: "warning", text: string) => void;
	send: (message: ClientMessage) => boolean;
}
const sources = {
	builtin: "slashBuiltin", extension: "slashExtension", prompt: "slashPrompt", skill: "slashSkill", plugin: "slashPlugin",
} as const;
type Choice = { role: OmpModelPickerRow } | SlashMatch;

/** Both pickers leave focus and selection in the draft until the user
 * accepts an item. Role rows always come from this conversation's OMP. */
export function useComposerChoices({ conversationId, active, roles, text, insertDraft, send, input, slashCommands, onNotice }: Options) {
	const { locale, t } = useI18n();
	const [cursor, setCursor] = useState(0);
	const menuId = useId();
	const menu = useRef<HTMLDivElement>(null);
	const [dismissed, setDismissed] = useState<string>();
	const [index, setIndex] = useState(0);
	const [help, setHelp] = useState(false);
	const [matches, setMatches] = useState<{ id: string; query: string; rows: OmpModelPickerRow[]; failed?: boolean }>();
	const slash = active && text.startsWith("/") ? text : undefined;
	const role = active && roles && /(?:^|\s)(@[\w.-]*)$/.exec(text.slice(0, cursor))?.[1];
	const query = role || slash || "";
	const enabled = !!query && dismissed !== text && !help;
	const current = matches?.id === conversationId && matches.query === role ? matches : undefined;
	const loading = enabled && !!role && !current;
	useEffect(() => { setIndex(0); setDismissed(undefined); }, [text, conversationId]);
	useEffect(() => { setHelp(false); }, [conversationId]);
	useEffect(() => {
		if (!enabled || !role) { setMatches(undefined); return; }
		const requestId = randomUuid();
		const fail = () => setMatches({ id: conversationId, query: role, rows: [], failed: true });
		const timeout = window.setTimeout(fail, 10000);
		const receive = (event: Event) => {
			const result = (event as CustomEvent<Extract<ServerMessage, { type: "omp_model_picker_result" }>>).detail;
			if (result.requestId === requestId && result.conversationId === conversationId) {
				window.clearTimeout(timeout);
				setMatches({ id: conversationId, query: role, rows: result.rows.filter(item => !!item.role), failed: !!result.error });
			}
		};
		const timer = window.setTimeout(() => {
			if (!send({ type: "omp_model_picker", conversationId, requestId, query: role, limit: 32 })) fail();
		}, 90);
		window.addEventListener("omp_model_picker_result", receive);
		return () => {
			window.clearTimeout(timer);
			window.clearTimeout(timeout);
			window.removeEventListener("omp_model_picker_result", receive);
		};
	}, [role, enabled, conversationId, send]);
	const items = useMemo<Choice[]>(() => {
		if (!enabled) return [];
		if (role) return current?.rows.map(row => ({ role: row })) ?? [];
		return slashMatches(slashCommands, text, cursor);
	}, [enabled, role, text, cursor, slashCommands, current]);
	const selected = index < items.length ? index : 0;
	useEffect(() => {
		menu.current?.querySelector(".slash-item.active")?.scrollIntoView({ block: "nearest" });
	}, [selected, items]);
	const close = () => { setHelp(false); setDismissed(text); };
	function accept(choice: Choice) {
		if ("command" in choice) {
			if (choice.command.unavailable) {
				onNotice("warning", t(`slashLimit_${choice.command.unavailable}`));
				return;
			}
			insertDraft(choice.value, choice.start, choice.end);
			setCursor(choice.start + choice.value.length);
		} else if (role) {
			const row = choice.role;
			if (!send({ type: "set_model", conversationId, modelId: row.provider + "/" + row.id, role: row.role, thinkingLevel: row.thinkingLevel })) return;
			insertDraft("", cursor - role.length, cursor);
		}
		close();
	}
	function navigate(event: KeyboardEvent<HTMLTextAreaElement>) {
		// Enter belongs to the picker even during the native lookup. In
		// particular, a quick keystroke must never dispatch a partial draft.
		if (event.key === "Escape" && (help || enabled && !!role) || loading && event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
			if (event.key === "Escape") close();
			return true;
		}
		if (!items.length || help) return false;
		switch (event.key) {
			case "ArrowUp": case "ArrowDown":
				setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
				break;
			case "Enter": {
				const item = items[selected];
				if ("command" in item && item.exact) return false;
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
	const roleStatus = enabled && !!role && !list;
	const panel = (help || list || roleStatus) && <div className="composer-choices" onKeyDown={e => {
		if (e.key === "Escape") { e.preventDefault(); close(); input.current?.focus(); }
	}}>
		<header><span>{t(help ? "slashCommands" : roleStatus ? "composerRoles" : "slashMenuHint")}</span><button type="button" onClick={() => { close(); input.current?.focus(); }} aria-label={t("close")}>Esc</button></header>
		{help ? <div className="slash-help-body">
			{!slashCommands.length && <p>{t("slashLoading")}</p>}
			{slashCommands.map(c => <div key={c.name} className="slash-help-row">{describe(c)}
				{!!c.subcommands?.length && <span className="slash-sub-list">{c.subcommands.map(s => s.name).join(" · ")}</span>}
			</div>)}
		</div> : roleStatus ? <p className="slash-help-row" role="status">{t(loading ? "loading" : current?.failed ? "composerRoleFailed" : "composerRoleEmpty")}</p> :
		<div className="slash-menu" id={menuId} role="listbox" ref={menu} aria-label={t(role ? "composerRoles" : "slashCommands")}>
			{items.map((choice, i) => <button key={i} type="button" id={menuId + "-" + i} role="option" aria-selected={i === selected}
				aria-disabled={"command" in choice && !!choice.command.unavailable || undefined}
				className={"slash-item" + (i === selected ? " active" : "")} onMouseEnter={() => setIndex(i)}
				onMouseDown={e => e.preventDefault()} onClick={() => accept(choice)}>
				{"command" in choice ? describe(choice.command) : <>
					<span className="slash-name">@{choice.role.role}</span>
					<span className="slash-desc">{choice.role.name} · {choice.role.provider}</span>
				</>}
			</button>)}
		</div>}
	</div>;
	return {
		panel, navigate, setCursor, showHelp: () => setHelp(true),
		controls: list ? menuId : undefined, selected: list ? menuId + "-" + selected : undefined,
	};
}
