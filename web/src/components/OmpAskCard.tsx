import { useId, useLayoutEffect, useRef, useState } from "react";
import { FiCheck, FiEdit3, FiHelpCircle, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import type { AskPanel } from "../omp-ask";
import type { OmpPanel } from "../types";
import { useInteraction, type OmpControlsProps } from "./OmpModePicker";

type Control = OmpPanel["controls"][number];

// A short name followed by a long explanation. Keep the full option
// available to screen readers and use the same short name in the note editor.
const optionParts = /^([^：:\n]{1,32})(?:：|: )(.{16,})$/u;

export function OmpAskCard(props: OmpControlsProps & { form: AskPanel; revision: number }) {
	const { form, revision } = props;
	const { steps, title, context, progress, options, input, actions, note, noteFor, draftNote, timeout } = form;
	const { busy, error, act } = useInteraction(props);
	const t = useT();
	const heading = useId();
	const editor = useRef<HTMLInputElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const navigation = useRef<HTMLElement>(null);
	const focusAfter = useRef<number>();
	const [draft, setDraft] = useState<string>();
	const dirty = !!input && draft !== undefined && draft !== input.value;
	const blocked = busy || dirty || note;
	const other = input?.label === "type your own";
	const compact = steps.length > 4 || steps.some(step => step.label.length > 28);
	useLayoutEffect(() => {
		const nav = navigation.current;
		if (!compact || !nav) return;
		// Move only the question strip. scrollIntoView would move the chat too.
		const reveal = () => {
			const step = nav.querySelector('[aria-current="step"]')?.getBoundingClientRect();
			const bounds = nav.getBoundingClientRect();
			if (step && (step.left < bounds.left || step.right > bounds.right)) {
				nav.scrollLeft += step.left - bounds.left - (bounds.width - step.width) / 2;
			}
		};
		reveal();
		const observer = new ResizeObserver(reveal);
		observer.observe(nav);
		return () => observer.disconnect();
	}, [compact, form.index, steps.length]);
	// An action receipt can arrive before React mounts the new field.
	// Only move focus after a local choice, never on load or reconnect.
	useLayoutEffect(() => {
		if (!props.connected || error) focusAfter.current = undefined;
		if (busy || focusAfter.current === undefined || focusAfter.current === revision) return;
		focusAfter.current = undefined;
		const active = document.activeElement;
		if (active !== document.body && !editor.current?.closest(".omp-ask-card")?.contains(active)) return;
		if (other && body.current) body.current.scrollTop = body.current.scrollHeight;
		editor.current?.focus();
	}, [busy, error, other, props.connected, revision]);
	const send = (control: Control, value?: string) => {
		if (busy || control.disabled) return;
		if (value === undefined) focusAfter.current = revision;
		act({ kind: "control", revision, id: control.id, value }, () => setDraft(undefined));
	};
	const apply = () => { if (input && dirty) send(input, draft); };
	const actionLabel = (label: string) => {
		switch (label) {
			case "Cancel": case "Keep": return t("cancel");
			case "Note": return t("ompAskNote");
			case "Save": return t("save");
			case "Submit": return t("ompAskSubmit");
			default: return label;
		}
	};
	const placeholder = note ? t("ompAskNote") : other || input?.label === "Ask"
		? t("ompAskCustom") : input?.label;
	return <section className="omp-native-card omp-action-card omp-ask-card" aria-labelledby={heading} aria-busy={busy}>
		<header className="omp-ask-head">
			{steps.length === 1 && !compact && <h3 id={heading}><FiHelpCircle aria-hidden="true" />{title}</h3>}
			{steps.length > 1 && <nav ref={navigation} aria-label={t("questionNavTitle")} className={compact ? "compact" : undefined}>
				{steps.map(({ label, control }, i) => <button key={i} type="button" className="omp-ask-step"
					id={control || compact ? undefined : heading} aria-current={control ? undefined : "step"}
					aria-label={compact ? label : undefined} title={compact ? label : undefined}
					aria-disabled={!control || blocked || control.disabled} tabIndex={control ? 0 : -1}
					onClick={() => { if (control && !blocked) send(control); }}>
					<span aria-hidden="true">{i + 1}</span>{!compact && label}
				</button>)}
			</nav>}
			{progress && <span className="omp-ask-progress" role="status">{t("ompAskProgress", progress)}</span>}
		</header>
		{error && <p role="alert" className="omp-native-error">{error}</p>}
		<div className="omp-ask-body" ref={body} key={form.index}>
			{compact && <h3 id={heading}>{title}</h3>}
			{context && <p className="omp-ask-context">{context}</p>}
			{options.length > 0 && <div className="omp-ask-options" role="group" aria-labelledby={heading}>
				{options.map(c => {
					const custom = c === options.at(-1) && c.label.startsWith("Other: ");
					const label = c.label === "Other…" ? t("questionOther") + "…" : custom
						? t("questionOther") + (other ? "" : " · " + c.label.slice(7)) : c.label;
					const parts = optionParts.exec(label);
					const detail = c.value?.replace(/^✎ draft · /, t("ompAskDraft") + " · ");
					return <button type="button" className="omp-ask-option" key={c.id} aria-label={label}
						aria-pressed={c.selected} aria-disabled={blocked || c.disabled} disabled={c.disabled || dirty || note}
						aria-describedby={c.value ? heading + "-" + c.id : undefined} onClick={() => send(c)}>
						<span className={c.kind === "toggle" ? "omp-ask-mark multi" : "omp-ask-mark"} aria-hidden="true">{c.selected && <FiCheck />}</span>
						<span className="omp-ask-copy">
							{parts ? <><strong>{parts[1]}</strong><span>{parts[2]}</span></> : label}
							{detail && <small id={heading + "-" + c.id}>{detail}</small>}
						</span>
					</button>;
				})}
			</div>}
		</div>
		{input && <form className="omp-ask-field" onSubmit={e => { e.preventDefault(); apply(); }}>
			{noteFor && <label htmlFor={heading + "-input"}>{t("ompAskNoteFor", { option: optionParts.exec(noteFor)?.[1] ?? noteFor })}</label>}
			<div>
				<input id={heading + "-input"} ref={editor} aria-label={noteFor ? undefined : placeholder || title} placeholder={placeholder}
					autoComplete="off" maxLength={16000} value={draft ?? input.value ?? ""} onChange={e => setDraft(e.target.value)}
					readOnly={busy} disabled={input.disabled} onKeyDown={e => {
						if (e.nativeEvent.isComposing) return;
						if (e.key === "Escape" && dirty) {
							e.stopPropagation();
							e.preventDefault();
							setDraft(undefined);
						}
					}} />
				{dirty && <button type="button" disabled={busy} className="omp-ask-action" aria-label={t("ompAskRevert")}
					title={t("ompAskRevert")} onClick={() => { setDraft(undefined); editor.current?.focus(); }}><FiX /></button>}
				{dirty && <button type="submit" className="omp-ask-action apply" disabled={busy || input.disabled}>{t("ompApply")}</button>}
			</div>
			{note && <small>{t(draftNote ? "ompAskNoteDraft" : "ompAskNoteHint")}</small>}
			{dirty && <small role="status">{t("ompAskEditHint")}</small>}
		</form>}
		<footer className="omp-ask-actions">
			{timeout && <span role="timer">{t("ompAskTimeoutIn", { seconds: timeout })}</span>}
			{actions.map(c => {
				const primary = c.label === "Submit" || c.label === "Save";
				const cancel = c.label === "Cancel" || c.label === "Keep";
				return <button type="button" className={`omp-ask-action${primary ? " primary" : cancel ? " cancel" : ""}`} key={c.id}
					disabled={c.disabled || dirty && !cancel} aria-disabled={busy || c.disabled || dirty && !cancel} onClick={() => send(c)}>
					{c.label === "Note" && <FiEdit3 aria-hidden="true" />}{primary && <FiCheck aria-hidden="true" />}{actionLabel(c.label)}
				</button>;
			})}
		</footer>
	</section>;
}
