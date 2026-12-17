import { useState } from "react";
import { FiEdit2 } from "react-icons/fi";
import { useT } from "../i18n";
import { editWikiTitle, wikiTitleSources } from "../wiki-document";
import { WikiDialog } from "./WikiDialog";

/** Title edits enter the same versioned draft as body edits. Never rename the file. */
export function WikiTitleEditor({ name, draft, disabled, onChange }: {
	name: string; draft: string; disabled: boolean; onChange: (value: string) => void;
}) {
	const t = useT();
	const [sources, setSources] = useState<ReturnType<typeof wikiTitleSources>>([]);
	const [index, setIndex] = useState(0), [value, setValue] = useState("");
	const source = sources[index];
	const changed = !!source && source.original !== draft;
	const labels = { yaml: t("wikiYamlTitle"), heading: t("wikiFirstHeading"), filename: t("wikiFilename") };
	const close = () => setSources([]);
	const select = (items: typeof sources, i: number) => { setIndex(i); setValue(items[i].value); };
	const valid = source && !source.locked && !disabled && !changed && value.trim() && value.trim() !== source.value;
	return <>
		<button type="button" className="wiki-edit-title" aria-haspopup="dialog" title={t("wikiEditTitle")} aria-label={t("wikiEditTitle")} disabled={disabled} onClick={() => {
			const items = wikiTitleSources(draft, name);
			setSources(items); select(items, 0);
		}}><FiEdit2 /></button>
		{source && <WikiDialog label={t("wikiEditTitle")} className="wiki-title-dialog" onClose={close}>
			<form onSubmit={event => {
				event.preventDefault();
				if (!valid) return;
				const next = editWikiTitle(draft, source, value);
				if (next !== null) { onChange(next); close(); }
			}}>
				<h2>{t("wikiEditTitle")}</h2>
				<fieldset>
					<legend>{t("wikiTitleSource")}</legend>
					{sources.map((item, i) => <label key={item.kind}>
						{sources.length > 1 && <input type="radio" name="source" checked={index === i} onChange={() => select(sources, i)} />}
						<span>{labels[item.kind]}</span>
					</label>)}
				</fieldset>
				<input key={index} autoFocus type="text" aria-label={t("wikiNewTitle")} disabled={source.locked || disabled || changed}
					value={value} onFocus={e => e.target.select()} onChange={e => setValue(e.target.value)} />
				<p role="status">{changed ? t("wikiTitleStale") : source.locked ? t("wikiTitleLocked")
					: source.kind === "filename" ? t("wikiTitleAddHeading", { name })
					: sources.length > 1 ? t(source.kind === "yaml" ? "wikiTitleYamlOnly" : "wikiTitleHeadingOnly") : t("wikiTitleKeepPath", { name })}</p>
				<footer><button type="button" onClick={close}>{t("cancel")}</button><button type="submit" disabled={!valid}>{t("save")}</button></footer>
			</form>
		</WikiDialog>}
	</>;
}
