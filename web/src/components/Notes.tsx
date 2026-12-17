import { useEffect, useMemo, useRef, useState } from "react";
import { FiCheck, FiCheckSquare, FiClock, FiCode, FiEdit3, FiEye, FiPlus, FiSearch, FiTrash2, FiType } from "react-icons/fi";
import { LuNotebookPen, LuPin, LuPinOff } from "react-icons/lu";
import { RichMarkdownEditor, type RichEditorHost } from "./RichMarkdownEditor";
import { RichDocumentPreview } from "./RichDocumentPreview";
import { withToken } from "../auth-token";
const notesHost: RichEditorHost = {
	async uploadImage(data, signal) {
		const response = await fetch(withToken("/api/notes/assets"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }), signal });
		if (!response.ok) throw Error("Image upload failed");
		return (await response.json()).path;
	},
	resolveImage: source => source.startsWith("/api/notes/assets/") ? withToken(source) : source,
};
import { useI18n, useT } from "../i18n";
import type { NotesController } from "../use-notes";
import { usePlaygroundHost } from "../playground-context";
import { runKey, startRun } from "../playground-run-store";
import { PlaygroundResult } from "./PlaygroundRun";

function noteExcerpt(body: string) {
	return body.slice(0, 512).replace(/<[^>]*>/g, " ").replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^(?:[-*+]\s+\[[ xX]\]|[-*+>#]+|\x60{3}\w*)\s*/gm, "").replace(/\s+/g, " ").trim();
}

export function NotesList({ notes: n }: { notes: NotesController }) {
	const { t, locale } = useI18n();
	const time = useMemo(() => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), [locale]);
	const date = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }), [locale]);
	const today = new Date().toDateString();
	return <div className="notes-list">
		<div className="notes-list-heading">
			<strong>{t("notesTitle")}</strong><span>{n.notes.length}</span>
			<button type="button" aria-label={t("notesNew")} title={t("notesNew")} disabled={n.creating} onClick={() => void n.create()}><FiPlus aria-hidden="true" /></button>
		</div>
		<label className="notes-search">
			<FiSearch aria-hidden="true" />
			<input type="search" aria-label={t("notesSearch")} placeholder={t("notesSearch")} value={n.query} onChange={e => n.setQuery(e.target.value)} />
		</label>
		{n.listError && <p role="alert">{t("notesFailed")} <button onClick={() => void n.refresh()}>{t("notesRetry")}</button></p>}
		{!n.listError && !n.notes.length && <p className="panel-empty">{t(n.query ? "notesNoMatches" : "notesEmpty")}</p>}
		{n.notes.map(note => {
			const updated = new Date(note.updatedAt);
			const title = note.title.trim() || t("notesUntitled");
			return <button type="button" key={note.id} className={`note-list-item ${n.selected === note.id ? "active" : ""}`}
				aria-current={n.selected === note.id ? "page" : undefined} title={title} onClick={() => n.select(note.id)}>
				<strong>{title}</strong>
				{note.pinned && <LuPin role="img" aria-label={t("notesPin")} />}
				<time dateTime={updated.toISOString()} title={updated.toLocaleString(locale)}>{(updated.toDateString() === today ? time : date).format(updated)}</time>
				<small>{noteExcerpt(note.body) || t("notesContentEmpty")}</small>
			</button>;
		})}
	</div>;
}
export function NotesEditor({ notes: n }: { notes: NotesController }) {
	const t = useT();
	const [source, setSource] = useState(false);
	const [preview, setPreview] = useState(false);
	const textarea = useRef<HTMLTextAreaElement>(null);
	// A Run started from a Note remembers the exact source it ran, so the result can
	// be labelled stale the moment that source is edited away. Hooks stay above the
	// `!d` early return.
	const { status } = usePlaygroundHost();
	const [lastRun, setLastRun] = useState<{ code: string; key: string } | null>(null);
	useEffect(() => { setLastRun(null); }, [n.selected]);
	const canRun = !!status?.enabled && status.python.available;
	// Only the Notes host offers a Run control; the Wiki host does not, so its code
	// blocks get no button at all.
	const host = useMemo<RichEditorHost>(() => canRun
		? { ...notesHost, runCode: code => { const key = runKey(`note:${n.selected}`, code); setLastRun({ code, key }); void startRun(key, code); } }
		: notesHost, [canRun, n.selected]);
	const d = n.draft;
	if (!d) return <section className="notes-editor notes-empty" aria-label={t("notesTitle")}>
		<LuNotebookPen aria-hidden="true" />
		<h2>{t(n.notes.length || n.query ? "notesTitle" : "notesEmpty")}</h2>
		<p>{t(n.notes.length || n.query ? "notesChoose" : "notesHint")}</p>
		<button type="button" disabled={n.creating} onClick={() => void n.create()}><FiPlus aria-hidden="true" />{t("notesNew")}</button>
	</section>;
	const state = t(d.saving ? "notesSaving" : d.error ? "notesSaveError" : d.dirty ? "notesPending" : "notesSaved");
	const Pin = d.note.pinned ? LuPinOff : LuPin;
	const Preview = preview ? FiEdit3 : FiEye;
	return <section className="notes-editor" aria-label={t("notesTitle")}>
		<div className="notes-toolbar">
			<div className="notes-modes">
				<button type="button" aria-pressed={!source && !preview} onClick={() => { setSource(false); setPreview(false); }}>
					<FiType aria-hidden="true" />{t("notesRich")}
				</button>
				<button type="button" aria-pressed={source && !preview} aria-label={t("notesSource")} title={t("notesSource")} onClick={() => { setSource(true); setPreview(false); }}>
					<FiCode aria-hidden="true" />Markdown
				</button>
				<button type="button" aria-pressed={preview} onClick={() => setPreview(value => !value)}>
					<Preview aria-hidden="true" />{t(preview ? "notesEdit" : "notesPreview")}
				</button>
			</div>
			<span role="status" className={d.error ? "error" : ""} title={state}>
				{d.error ? null : d.saving || d.dirty ? <FiClock aria-hidden="true" /> : <FiCheck aria-hidden="true" />}{state}
			</span>
			<div className="notes-actions">
				<button type="button" title={t("notesTodo")} aria-label={t("notesTodo")} onClick={() => {
					const at = textarea.current?.selectionStart ?? d.note.body.length;
					const marker = (at > 0 && d.note.body[at - 1] !== "\n" ? "\n" : "") + "- [ ] ";
					n.edit({ body: d.note.body.slice(0, at) + marker + d.note.body.slice(at) }); setPreview(false);
					requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(at + marker.length, at + marker.length); });
				}}><FiCheckSquare aria-hidden="true" /></button>
				<button type="button" title={t(d.note.pinned ? "notesUnpin" : "notesPin")} aria-label={t(d.note.pinned ? "notesUnpin" : "notesPin")}
					aria-pressed={d.note.pinned} onClick={() => n.edit({ pinned: !d.note.pinned })}><Pin aria-hidden="true" /></button>
				<button type="button" className="notes-remove" title={t("notesDelete")} aria-label={t("notesDelete")} disabled={d.saving}
					onClick={() => { if (window.confirm(t("notesDeleteConfirm"))) void n.remove(); }}><FiTrash2 aria-hidden="true" /></button>
			</div>
		</div>
		{d.error > 0 && <div className="notes-error" role="alert"><p>{t(d.error === 409 || d.error === 404 ? "notesConflict" : "notesFailed")}</p>
			{d.error !== 409 && d.error !== 404 && <button onClick={() => void n.save(n.selected)}>{t("notesRetry")}</button>}
			<button disabled={d.saving} onClick={() => { if (window.confirm(t("notesReloadConfirm"))) void n.reload(); }}>{t("notesReload")}</button>
			<button disabled={d.saving || n.creating} onClick={() => void n.create(true)}>{t("notesSaveCopy")}</button>
		</div>}
		<input className="note-title" aria-label={t("notesName")} placeholder={t("notesUntitled")} maxLength={500} value={d.note.title} onChange={e => n.edit({ title: e.target.value })} />
		{preview ? <div className="fp-markdown">
			<RichDocumentPreview key={n.selected} value={d.note.body} onChange={body => n.edit({ body })} host={host} />
		</div> : !source ?
			<RichMarkdownEditor key={n.selected} value={d.note.body} onChange={body => n.edit({ body })} readOnly={false} host={host} compact /> :
			<textarea ref={textarea} aria-label={t("notesBody")} placeholder={t("notesBodyHint")} value={d.note.body} onChange={e => n.edit({ body: e.target.value })} />}
		{lastRun && !preview && <PlaygroundResult runKey={lastRun.key} stale={!d.note.body.includes(lastRun.code)} />}
	</section>;
}
