import { useMemo, useState } from "react";
import { useT } from "../i18n";
import { WikiDialog } from "./WikiDialog";
import { SNAPSHOT_LIMIT, snapshotBytes } from "../current-file";

export type WikiExcerpt = { id: string; source: string; text: string; startLine: number; endLine: number };

function size(bytes: number) {
	return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

export function WikiSnapshotRange({ id, read, selection, onSelect, disabled }: {
	id: string; read: () => string | undefined; selection: WikiExcerpt | null; onSelect: (value: WikiExcerpt | null) => void; disabled: boolean;
}) {
	const t = useT();
	const [source, setSource] = useState<string>();
	return <div className="wiki-snapshot-range">
		<span role="status">{selection ? t("wikiRangeSummary", { start: selection.startLine, end: selection.endLine, size: size(snapshotBytes(selection.text)) }) : t("wikiRangeLimit")}</span>
		<button disabled={disabled} onClick={() => setSource(read())}>{t(selection ? "wikiRangeChange" : "wikiRangePick")}</button>
		{source !== undefined && <RangePicker id={id} source={source} onClose={() => setSource(undefined)}
			onSelect={value => { setSource(undefined); onSelect(value); }} />}
	</div>;
}

function RangePicker({ id, source, onClose, onSelect }: {
	id: string; source: string; onClose: () => void; onSelect: (excerpt: WikiExcerpt) => void;
}) {
	const t = useT();
	// Textarea offsets use LF. Keep the original draft untouched and guard its identity on send.
	const text = useMemo(() => source.replace(/\r\n?/g, "\n"), [source]);
	const lines = useMemo(() => text.split("\n"), [text]);
	const [first, setFirst] = useState("1"), [last, setLast] = useState("1");
	const [selection, setSelection] = useState<string>();
	const startLine = Number(first), endLine = Number(last);
	const valid = Number.isInteger(startLine) && Number.isInteger(endLine) && startLine >= 1 && endLine >= startLine && endLine <= lines.length;
	const selected = selection ?? (valid ? lines.slice(startLine - 1, endLine).join("\n") : "");
	const bytes = snapshotBytes(selected);
	const label = t("wikiRangeTitle");
	return <WikiDialog label={label} className="wiki-range-dialog" onClose={onClose}>
		<h2>{label}</h2>
		<p>{t("wikiRangeHelp", { lines: lines.length })}</p>
		<section>
			<label>{t("wikiRangeStart")}<input type="number" min={1} max={lines.length} value={first} onChange={e => { setSelection(undefined); setFirst(e.target.value); }} /></label>
			<label>{t("wikiRangeEnd")}<input type="number" min={1} max={lines.length} value={last} onChange={e => { setSelection(undefined); setLast(e.target.value); }} /></label>
		</section>
		<textarea readOnly spellCheck={false} aria-label={t("wikiRangeSource")} value={text} onSelect={event => {
			const { selectionStart: from, selectionEnd: to } = event.currentTarget;
			if (from === to) return;
			const chosen = text.slice(from, to);
			const line = text.slice(0, from).split("\n").length;
			setSelection(chosen); setFirst(String(line)); setLast(String(line + chosen.split("\n").length - 1));
		}} />
		<output>{valid ? t("wikiRangeSummary", { start: startLine, end: endLine, size: size(bytes) }) : t("wikiRangeInvalid")}</output>
		{bytes > SNAPSHOT_LIMIT && <p role="alert">{t("wikiRangeLimit")}</p>}
		{selected.length > 0 && <pre tabIndex={0}>{selected.slice(0, 480)}{selected.length > 480 ? "…" : ""}</pre>}
		<footer>
			<button onClick={onClose}>{t("cancel")}</button>
			<button className="primary" disabled={!valid || !selected.trim() || bytes > SNAPSHOT_LIMIT} onClick={() => onSelect({ id, source, startLine, endLine, text: selected })}>{t("wikiRangeUse")}</button>
		</footer>
	</WikiDialog>;
}
