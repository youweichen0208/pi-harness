import { useEffect, useState } from "react";
import type { IconType } from "react-icons";
import { LuBold, LuIndentDecrease, LuIndentIncrease, LuItalic, LuList, LuListOrdered, LuPaintbrush, LuRedo2, LuRemoveFormatting, LuSquareCheck, LuStrikethrough, LuSubscript, LuSuperscript, LuUnderline, LuUndo2 } from "react-icons/lu";
import { useT } from "../i18n";
import type { RichCommands, RichCommand } from "../rich-commands";

const compactIcons: Partial<Record<RichCommand, IconType>> = {
	undo: LuUndo2, redo: LuRedo2, bold: LuBold, italic: LuItalic, insertUnorderedList: LuList, task: LuSquareCheck,
	underline: LuUnderline, strikeThrough: LuStrikethrough, superscript: LuSuperscript, subscript: LuSubscript,
	clear: LuRemoveFormatting, insertOrderedList: LuListOrdered, indent: LuIndentIncrease, outdent: LuIndentDecrease,
};

export function RichFormattingToolbar({ compact, commands, onFold, painter, painterDisabled, onPaint }: { compact: boolean; commands: RichCommands; onFold?: () => void; painter: boolean; painterDisabled: boolean; onPaint: (sticky: boolean) => void }) {
	const t = useT(); const [more, setMore] = useState(!compact && window.innerWidth > 700);
	const disabled = !commands.enabled;
	useEffect(() => {
		const narrow = matchMedia("(max-width: 700px)");
		const changed = () => { if (narrow.matches) setMore(false); };
		narrow.addEventListener("change", changed); return () => narrow.removeEventListener("change", changed);
	}, []);
	const button = (id: RichCommand, text?: string) => {
		const label = t(commands.describe(id).label);
		const Icon = compact && compactIcons[id];
		return <button type="button" disabled={disabled} title={label} aria-label={label} onMouseDown={e => { e.preventDefault(); commands.prepare(); }} onClick={() => commands.execute(id)}>{Icon ? <Icon aria-hidden="true" /> : text ?? label}</button>;
	};
	const foldButton = onFold ? <button type="button" disabled={disabled} title={t("richFoldSelection")} aria-label={t("richFoldSelection")} onMouseDown={e => e.preventDefault()} onClick={() => onFold()}>{t("richFoldSelection")}</button> : null;
	const paintButton = <button type="button" disabled={disabled || painterDisabled} title={painterDisabled ? t("richPainterNothingToCopy") : t("richPainterSticky")} aria-label={t("richPainter")} aria-pressed={painter} onMouseDown={e => e.preventDefault()} onClick={e => onPaint(e.detail > 1)}>{compact ? <LuPaintbrush aria-hidden="true" /> : "🖌"}</button>;
	const select = (id: RichCommand, initial = "") => {
		const definition = commands.describe(id), label = t(definition.label);
		return <select aria-label={label} defaultValue={initial} disabled={disabled} onFocus={commands.prepare} onChange={e => { commands.execute(id, e.target.value); if (!initial) e.target.value = ""; }}>
			{!initial && <option value="" disabled>{label}</option>}
			{definition.options?.map(option => <option key={option.value} value={option.value}>{option.label ? t(option.label) + (option.suffix ?? "") : option.text ?? option.value}</option>)}
		</select>;
	};
	return <div className="rich-format-tools" role="toolbar" aria-label={t("richFormatToolbar")}>
		{button("undo", "↶")}{button("redo", "↷")}{select("formatBlock")}
		{button("bold", "B")}{button("italic", "I")}{button("insertUnorderedList", "• ≡")}{button("task", "☑")}
		<select aria-label={t("richBlocksGroup")} disabled={disabled} defaultValue="" onFocus={commands.prepare} onChange={e => { commands.insert(e.target.value); e.target.value = ""; }}><option value="" disabled>＋ {t("richInsertMenu")}</option>{([['tip','richGreenBlock'],['glk','richBlueBlock'],['warning','richYellowBlock'],['collapse','richCollapse'],['tp','richImage'],['link','wikiAddLink'],['card','richLinkCard']] as const).map(([id,label]) => <option key={id} value={id}>{t(label)}</option>)}</select>
		<button type="button" aria-expanded={more} onClick={() => setMore(!more)}>{t("richMore")}</button>
		{more && <div className="rich-format-more">
			{select("font-size", "15px")}
			{button("underline", "U")}{button("strikeThrough", "S̶")}{button("superscript", "x²")}{button("subscript", "x₂")}
			{paintButton}{button("clear", "⌫")}
			{select("color")}{select("highlight")}{select("text-align")}{select("line-height", "1.74")}
			{button("insertOrderedList", "1. ≡")}{button("indent", "→")}{button("outdent", "←")}
			{(['yy','fgx','bg','dmk'] as const).map((id,i) => <button key={id} type="button" disabled={disabled} onMouseDown={e => { e.preventDefault(); commands.prepare(); }} onClick={() => commands.insert(id)}>{t((['richQuote','richDivider','richTable','richCodeBlock'] as const)[i])}</button>)}
			{button("plainBlock")}
			{foldButton}
		</div>}
	</div>;
}
