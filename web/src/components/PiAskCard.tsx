import { useId, useLayoutEffect, useRef, useState } from "react";
import { FiCheck, FiEdit3, FiHelpCircle, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import type { AskPanel, Control } from "../pi-ask";
import { useInteraction, type PiControlsProps } from "./PiModePicker";

// A short name followed by a long explanation. Keep the full option
// available to screen readers and use the same short name in the note editor.
const optionParts = /^([^：:\n]{1,32})(?:：|: )(.{16,})$/u;

export function PiAskCard(props: PiControlsProps & { form: AskPanel; revision: number }) {
	const { form, revision } = props;
	const { steps, title, context, progress, options, input, actions, note, noteFor, draftNote } = form;
	const { busy, error, act } = useInteraction(props);
	const t = useT();
	const heading = useId();
	const card = useRef<HTMLElement>(null);
	const editor = useRef<HTMLInputElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const navigation = useRef<HTMLElement>(null);
	const focusAfter = useRef<number>();
	const [draft, setDraft] = useState<string>();
	const dirty = !!input && draft !== undefined && draft !== input.value;
	const blocked = busy || dirty || note;
	const canStepWithDraft = !busy && !note;
	const effectiveCurrent = dirty && !note ? (!!draft?.trim() || form.nonCustomSelected) : form.currentAnswered;
	const effectiveAnswered = form.answeredCount - (form.currentAnswered ? 1 : 0) + (effectiveCurrent ? 1 : 0);
	const other = input?.label === "type your own";
	const compact = steps.length > 4 || steps.some(step => step.label.length > 28);
	const isPlanProposal = steps.length === 1 && title === "Switch to read-only Plan mode?";
	const displayTitle = isPlanProposal ? t("piPlanProposeTitle") : title;
	const optionText = (raw: string) => {
		if (isPlanProposal) {
			if (raw === "Enter Plan mode") return t("piPlanProposeEnter");
			if (raw === "Continue without a plan") return t("piPlanProposeSkip");
		}
		return raw;
	};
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
	// Move from a submitted or empty composer to a new question. Keep the
	// current focus for unsent edits, inactive tabs, and restored history.
	useLayoutEffect(() => {
		const active = document.activeElement;
		if (!(active instanceof HTMLTextAreaElement) || !active.closest(".inputbar") ||
			!card.current?.closest(".main")?.contains(active) || active.value && !active.dataset.submitted) return;
		const control = editor.current ?? card.current.querySelector<HTMLButtonElement>(".pi-ask-option:enabled");
		control?.focus({ preventScroll: true });
	}, []);
	// An action receipt can arrive before React mounts the new field.
	// Only move focus after a local choice, never on load or reconnect.
	useLayoutEffect(() => {
		if (!props.connected || error) focusAfter.current = undefined;
		if (busy || focusAfter.current === undefined || focusAfter.current === revision) return;
		focusAfter.current = undefined;
		const active = document.activeElement;
		if (active !== document.body && !editor.current?.closest(".pi-ask-card")?.contains(active)) return;
		if (other && body.current) body.current.scrollTop = body.current.scrollHeight;
		editor.current?.focus();
	}, [busy, error, other, props.connected, revision]);
	const send = (control: Control, value?: string, allowDirect = false) => {
		if (busy || (control.disabled && !allowDirect)) return;
		if (value === undefined) focusAfter.current = revision;
		act({ kind: "control", revision, id: control.id, value }, () => setDraft(undefined));
	};
	const apply = () => { if (input && dirty) send(input, draft); };
	const actionLabel = (label: string) => {
		switch (label) {
			case "Cancel": case "Keep": return t("cancel");
			case "Note": return t("piAskNote");
			case "Save": return t("save");
			case "Submit": return t("piAskSubmit");
			default: return label;
		}
	};
	const placeholder = note ? t("piAskNote") : other || input?.label === "Ask"
		? t("piAskCustom") : input?.label;
	return <section ref={card} className="pi-native-card pi-action-card pi-ask-card" aria-labelledby={heading} aria-busy={busy}
		onKeyDown={event => {
			if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.repeat || dirty || busy) return;
			const cancel = actions.find(action => action.label === (note ? "Keep" : "Cancel"));
			if (cancel) send(cancel);
		}}>
		<header className="pi-ask-head">
			{steps.length === 1 && !compact && <h3 id={heading}><FiHelpCircle aria-hidden="true" />{displayTitle}</h3>}
			{steps.length > 1 && <nav ref={navigation} aria-label={t("questionNavTitle")} className={compact ? "compact" : undefined}>
				{steps.map(({ label, control }, i) => <button key={i} type="button" className="pi-ask-step"
					id={control || compact ? undefined : heading} aria-current={control ? undefined : "step"}
					aria-label={compact ? label : undefined} title={compact ? label : undefined}
					aria-disabled={!control || !canStepWithDraft || control.disabled} tabIndex={control ? 0 : -1}
					onClick={() => { if (control && canStepWithDraft) send(control, dirty ? draft : undefined); }}>
					<span aria-hidden="true">{i + 1}</span>{!compact && label}
				</button>)}
			</nav>}
			{progress && <span className="pi-ask-progress" role="status">{t("piAskProgress", progress)}</span>}
		</header>
		{error && <p role="alert" className="pi-native-error">{error}</p>}
		<div className="pi-ask-body" ref={body} key={form.index}>
			{compact && <h3 id={heading}>{displayTitle}</h3>}
			{context && <p className="pi-ask-context">{context}</p>}
			{options.length > 0 && <div className="pi-ask-options" role="group" aria-labelledby={heading}>
				{options.map(c => {
					const custom = c === options.at(-1) && c.label.startsWith("Other: ");
					const label = c.label === "Other…" ? t("questionOther") + "…" : custom
						? t("questionOther") + (other ? "" : " · " + c.label.slice(7)) : optionText(c.label);
					const parts = optionParts.exec(label);
					const detail = c.value?.replace(/^✎ draft · /, t("piAskDraft") + " · ");
					return <button type="button" className="pi-ask-option" key={c.id} aria-label={label}
						aria-pressed={c.selected} aria-disabled={blocked || c.disabled} disabled={c.disabled || dirty || note}
						aria-describedby={c.value ? heading + "-" + c.id : undefined} onClick={() => send(c)}>
						<span className={c.kind === "toggle" ? "pi-ask-mark multi" : "pi-ask-mark"} aria-hidden="true">{c.selected && <FiCheck />}</span>
						<span className="pi-ask-copy">
							{parts ? <><strong>{parts[1]}</strong><span>{parts[2]}</span></> : label}
							{detail && <small id={heading + "-" + c.id}>{detail}</small>}
						</span>
					</button>;
				})}
			</div>}
		</div>
		{input && <form className="pi-ask-field" onSubmit={e => { e.preventDefault(); apply(); }}>
			{noteFor && <label htmlFor={heading + "-input"}>{t("piAskNoteFor", { option: optionParts.exec(noteFor)?.[1] ?? noteFor })}</label>}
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
				{dirty && <button type="button" disabled={busy} className="pi-ask-action" aria-label={t("piAskRevert")}
					title={t("piAskRevert")} onClick={() => { setDraft(undefined); editor.current?.focus(); }}><FiX /></button>}
				{dirty && <button type="submit" className="pi-ask-action apply" disabled={busy || input.disabled}>{t("piApply")}</button>}
			</div>
			{note && <small>{t(draftNote ? "piAskNoteDraft" : "piAskNoteHint")}</small>}
			{dirty && <small role="status">{t("piAskEditHint")}</small>}
		</form>}
		<footer className="pi-ask-actions">
			{actions.filter(c => !(isPlanProposal && !input && c.label === "Submit")).map(c => {
				const primary = c.label === "Submit" || c.label === "Save";
				const cancel = c.label === "Cancel" || c.label === "Keep";
				const canDirect = dirty && (c.label === "Save" || c.label === "Submit");
				const disabled = c.label === "Submit"
					? (dirty && !note ? effectiveAnswered < form.totalCount : c.disabled)
					: c.disabled || (dirty && !cancel && !canDirect);
				return <button type="button" className={`pi-ask-action${primary ? " primary" : cancel ? " cancel" : ""}`} key={c.id}
					disabled={disabled} aria-disabled={busy || disabled} onClick={() => send(c, canDirect ? draft : undefined, canDirect && !disabled)}>
					{c.label === "Note" && <FiEdit3 aria-hidden="true" />}{primary && <FiCheck aria-hidden="true" />}{actionLabel(c.label)}
				</button>;
			})}
		</footer>
	</section>;
}
