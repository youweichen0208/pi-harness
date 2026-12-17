import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FiCheck, FiChevronDown, FiChevronUp, FiClipboard, FiCpu, FiEdit3, FiList, FiMessageSquare, FiSave, FiX } from "react-icons/fi";
import type { ExecutionModel, OmpInteraction, OmpPlanChoice, OmpPlanReview } from "../types";
import { useT } from "../i18n";
import { Dropdown } from "./Dropdown";
import { Markdown, ReplyDocument } from "./Markdown";
import { useInteraction, type OmpControlsProps } from "./OmpModePicker";

type ReviewAction = Extract<OmpInteraction, { kind: "review" }>;
type Selection = { at: number; quote: string };

/** Map visible Markdown back to UTF-16 source offsets, including repeated passages. */
function selectedSource(container: HTMLElement, source: string): Selection | undefined {
	const selection = container.ownerDocument.getSelection();
	if (!selection?.rangeCount || selection.isCollapsed) return;
	const range = selection.getRangeAt(0);
	if (!container.contains(range.commonAncestorContainer)) return;
	const quote = selection.toString().trim();
	if (!quote) return;
	const start = range.startContainer;
	const block = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>("[data-source-start]");
	const line = Number(block?.dataset.sourceStart ?? 1);
	const lines = source.split("\n");
	const offset = line > 1 ? lines.slice(0, line - 1).join("\n").length + 1 : 0;
	const limit = block ? lines.slice(0, Number(block.dataset.sourceEnd)).join("\n").length : source.length;
	const before = block && container.ownerDocument.createRange();
	if (block && before) { before.selectNodeContents(block); before.setEnd(range.startContainer, range.startOffset); }
	const copies = before ? before.toString().split(quote).length - 1 : 0;
	let at = offset;
	for (let i = 0; i <= copies; i++) {
		at = source.indexOf(quote, at);
		if (at < 0 || at + quote.length > limit) {
			const whole = source.slice(offset, limit).trim();
			return whole ? { quote: whole, at: source.indexOf(whole, offset) } : undefined;
		}
		if (i < copies) at += quote.length;
	}
	return { at, quote };
}

type Approval = Extract<OmpPlanChoice, "execute" | "compact" | "keep">;
type ApprovalOption = OmpPlanReview["options"][number] & { id: Approval };
function isApproval(option: OmpPlanReview["options"][number]): option is ApprovalOption {
	return option.id === "execute" || option.id === "compact" || option.id === "keep";
}

// Read the headings from the rendered Markdown, so a heading in a blockquote
// cannot shift later jump targets and identical headings stay distinct.
function usePlanSections(text: string, editing: boolean) {
	const body = useRef<HTMLDivElement>(null);
	const [sections, setSections] = useState<HTMLElement[]>([]);
	const [current, setCurrent] = useState(0);
	const jumpTop = useRef<number>();
	const lastRead = useRef(0);
	useLayoutEffect(() => {
		const root = body.current;
		if (!root) return;
		const nodes = Array.from(root.querySelectorAll<HTMLElement>(":scope > .md > :is(h1,h2,h3)"))
			.filter(el => el.textContent?.trim());
		setSections(nodes);
		// Editing temporarily replaces the reader. Return to the same passage.
		root.scrollTop = lastRead.current;
		const follow = () => {
			lastRead.current = root.scrollTop;
			if (root.scrollTop === jumpTop.current) return;
			jumpTop.current = undefined;
			const bottom = root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
			const at = bottom ? nodes.length - 1 : nodes.findLastIndex(node => node.offsetTop <= root.scrollTop + 20);
			setCurrent(Math.max(0, at));
		};
		jumpTop.current = undefined;
		follow();
		root.addEventListener("scroll", follow);
		return () => root.removeEventListener("scroll", follow);
	}, [text, editing]);
	const jump = (index: number) => {
		const el = sections[index];
		if (!el || !body.current) return;
		body.current.scrollTop = el.offsetTop - 12;
		// Multiple short sections at the end can share the same scroll position.
		jumpTop.current = body.current.scrollTop;
		setCurrent(index);
	};
	return { body, sections, current, jump };
}

function PlanPicker({ label, icon, value, items, select, up, disabled }: {
	label: string;
	icon: ReactNode;
	value: string;
	items: { label: string; nested?: boolean; current: boolean }[];
	select: (index: number) => void;
	up?: boolean;
	disabled?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const container = useRef<HTMLDivElement>(null);
	return <div ref={container} className="omp-plan-picker" onBlur={e => {
		if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
	}}>
		<Dropdown open={open && !disabled} onOpenChange={setOpen} disabled={disabled} direction={up ? "up" : "down"}
			keyboardNavigation align="left" triggerTitle={value}
			trigger={<>{icon}<span className="visually-hidden">{label}</span><span className="omp-plan-value">{value}</span></>}>
			{open && items.map((item, i) => <button key={i} type="button" className="dd-item" data-nested={item.nested || undefined}
				aria-current={item.current ? "true" : undefined} onClick={() => {
					setOpen(false);
					container.current?.querySelector<HTMLButtonElement>(".chip")?.focus({ preventScroll: true });
					select(i);
				}}>
				<span>{item.label}</span>{item.current && <FiCheck aria-hidden="true" />}
			</button>)}
		</Dropdown>
	</div>;
}

function PlanNavigation({ sections, current, jump }: ReturnType<typeof usePlanSections>) {
	const t = useT();
	if (sections.length < 2) return null;
	const firstLevel = sections.some(el => el.tagName === "H1") ? "H1" : "H2";
	const items = sections.map((node, i) => ({
		label: node.textContent!.trim(), current: i === current, nested: node.tagName > firstLevel,
	}));
	return <nav className="omp-plan-toc" aria-label={t("ompPlanSections")}>
		<PlanPicker label={t("ompPlanSections")} icon={<FiList aria-hidden="true" />}
			value={items[current].label} items={items} select={jump} />
		<span className="omp-plan-progress">{current + 1} / {items.length}</span>
		<button type="button" className="icon-btn omp-plan-prev" disabled={!current} onClick={() => jump(current - 1)}
			aria-label={t("ompPlanPrev")} title={t("ompPlanPrev")}><FiChevronUp aria-hidden="true" /></button>
		<button type="button" className="icon-btn omp-plan-next" disabled={current === items.length - 1} onClick={() => jump(current + 1)}
			aria-label={t("ompPlanNext")} title={t("ompPlanNext")}><FiChevronDown aria-hidden="true" /></button>
	</nav>;
}

function PlanContext({ options, choice, choose, busy }: {
	options: ApprovalOption[];
	choice?: Approval;
	choose: (id: Approval) => void;
	busy: boolean;
}) {
	const t = useT();
	const id = useId();
	return <fieldset className="omp-plan-context" disabled={busy}>
		<legend className="visually-hidden">{t("ompExecutionContext")}</legend>
		<div className="omp-plan-choices">
			{options.map(option => <label key={option.id}>
				<input type="radio" name={id} value={option.id} disabled={option.disabled} checked={option.id === choice}
					onChange={() => choose(option.id)} aria-describedby={option.id === choice ? id : undefined} />
				<span>{option.id === choice && <FiCheck aria-hidden="true" />}{t(`ompApproval_${option.id}`)}</span>
			</label>)}
		</div>
		<p id={id} aria-live="polite">{choice ? t(`ompContextHint_${choice}`) : t("ompPlanUnavailable")}</p>
	</fieldset>;
}

export function OmpPlanCard(props: OmpControlsProps & { review: OmpPlanReview }) {
	const { review } = props;
	const t = useT();
	const { act, error, busy: sending } = useInteraction(props);
	const busy = sending || !!props.session?.cold;
	const [selectedModel, setModel] = useState<ExecutionModel>();
	const models = (review.models ?? []).flatMap(model => model.levels.map(thinkingLevel => ({
		label: model.provider + "/" + model.modelId + " · " + thinkingLevel,
		value: { provider: model.provider, modelId: model.modelId, thinkingLevel },
	})));
	const execution = selectedModel ?? review.execution;
	const selected = models.findIndex(m => m.value.provider === execution?.provider && m.value.modelId === execution.modelId
		&& m.value.thinkingLevel === execution.thinkingLevel);
	const [draft, setDraft] = useState<{ revision: number; text: string }>();
	const [feedback, setFeedback] = useState("");
	const [selection, setSelection] = useState<Selection>();
	const [saved, setSaved] = useState(false);
	const [choice, setChoice] = useState<Approval>("execute");
	const feedbackBox = useRef<HTMLTextAreaElement>(null);
	const navigation = usePlanSections(review.text, !!draft);
	const approval = review.options.filter(isApproval);
	const approve = approval.find(o => o.id === choice && !o.disabled) ?? approval.find(o => !o.disabled);
	const send = (action: ReviewAction["action"], fields?: Partial<ReviewAction>, done?: () => void) => {
		setSaved(false);
		act({ kind: "review", reviewId: review.id, revision: review.revision, action, ...fields }, done);
	};
	const annotate = () => {
		if (!navigation.body.current || !review.commentable || busy || feedback.trim()) return;
		const selected = selectedSource(navigation.body.current, review.text);
		if (selected) setSelection(selected);
	};
	useLayoutEffect(() => {
		if (selection) feedbackBox.current?.focus({ preventScroll: true });
	}, [selection]);
	const changes = !!feedback.trim() || review.comments.length > 0;
	const apply = () => {
		if (selection) send("comment", { ...selection, text: feedback.trim() }, () => { setFeedback(""); setSelection(undefined); });
		else if (changes) send("refine", feedback.trim() ? { text: feedback.trim() } : undefined);
		else if (approve && execution && selected >= 0) send(approve.id, { execution });
	};
	const actionLabel = selection ? t("ompAddComment") : changes ? t("ompRequestChanges") : t("ompApprove");
	return <section className="omp-native-card omp-plan-card" aria-label={t("ompReviewPlan")}>
		<header>
			<div className="omp-native-head">
				<FiClipboard aria-hidden="true" />
				<h3>{review.title || t("ompReviewPlan")}</h3>
				{props.session?.cold && <button className="btn" type="button" disabled={sending}
						onClick={() => act({ kind: "mode", mode: "plan", action: "enter" })}>{t("resumePlan")}</button>}
				{!draft && !props.session?.cold && <>
					{review.editable && <button type="button" disabled={busy} className="icon-btn" aria-label={t("ompEditPlan")} title={t("ompEditPlan")}
						onClick={() => { setDraft({ revision: review.revision, text: review.text }); setSelection(undefined); }}><FiEdit3 aria-hidden="true" /></button>}
					<button type="button" disabled={busy} className="icon-btn" aria-label={t("ompSavePlan")} title={t("ompSavePlan")}
						onClick={() => send("save", {}, () => setSaved(true))}><FiSave aria-hidden="true" /></button>
					<button type="button" disabled={busy} className="icon-btn" aria-label={t("ompCloseReview")} title={t("ompCloseReview")}
						onClick={() => send("cancel")}><FiX aria-hidden="true" /></button>
				</>}
			</div>
			{error && <p className="omp-native-error" role="alert">{error}</p>}
			<div className="omp-plan-saved" role="status">{saved && t("ompPlanSaved")}</div>
			{!draft && <PlanNavigation {...navigation} />}
		</header>
		{draft ? <>
			<textarea className="omp-plan-source" aria-label={t("ompEditPlan")} readOnly={busy} value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value })} autoFocus />
			<footer>
				{draft.revision !== review.revision && draft.text !== review.text && <p role="alert" className="omp-native-error">{t("ompPlanChanged")}</p>}
				<div className="omp-native-actions">
					<button type="button" className="btn" disabled={busy} onClick={() => setDraft(undefined)}>{t("cancel")}</button>
					<button type="button" className="btn primary" disabled={busy || !draft.text.trim() || draft.text === review.text || draft.revision !== review.revision}
						onClick={() => send("edit", { text: draft.text }, () => setDraft(undefined))}>{t("ompApplyPlanEdit")}</button>
				</div>
			</footer>
		</> : <>
			<div className="omp-plan-body" ref={navigation.body} role="region" aria-label={t("ompPlanContent")} tabIndex={0}
				onMouseUp={annotate} onKeyUp={e => { if (e.key === "Shift") annotate(); }}>
				<ReplyDocument.Provider value><Markdown text={review.text} sourceLines /></ReplyDocument.Provider>
			</div>
			<footer>
				{review.comments.length > 0 && <div className="omp-plan-notes">
					{review.comments.map(comment => <div className="omp-plan-note" key={comment.id}>
						<FiMessageSquare aria-hidden="true" />
						<div><q>{comment.quote}</q><p>{comment.note}</p></div>
						<button type="button" className="icon-btn" disabled={busy} aria-label={t("ompRemoveComment")}
							onClick={() => send("uncomment", { commentId: comment.id })}><FiX aria-hidden="true" /></button>
					</div>)}
				</div>}
				{selection && <div className="omp-plan-note"><FiMessageSquare aria-hidden="true" /><q>{selection.quote}</q>
					<button type="button" disabled={busy} className="icon-btn" onClick={() => {
						setSelection(undefined);
						setFeedback("");
					}} aria-label={t("cancel")}><FiX aria-hidden="true" /></button></div>}
				{(selection || !review.comments.length) && <label className="omp-plan-input">
					<FiMessageSquare aria-hidden="true" />
					<span className="visually-hidden">{t(selection ? "ompWriteComment" : "ompPlanFeedback")}</span>
					<textarea className="omp-plan-feedback" ref={feedbackBox} readOnly={busy} rows={1}
						placeholder={t(selection ? "ompWriteComment" : review.commentable ? "ompPlanFeedbackHint" : "ompPlanFeedback")}
						value={feedback} onChange={e => setFeedback(e.target.value)} />
				</label>}
				<div className="omp-native-actions">
					{!changes && !selection && <>
						<PlanContext options={approval} choice={approve?.id} choose={setChoice} busy={busy} />
						{models.length > 0 && <PlanPicker label={t("ompExecutionModel")} icon={<FiCpu aria-hidden="true" />} up disabled={busy}
							value={models[selected]?.label ?? t("ompExecutionModel")}
							items={models.map(({ label }, i) => ({ label, current: i === selected }))}
							select={i => setModel(models[i].value)} />}
					</>}
					<button className="btn primary omp-plan-submit" type="button" disabled={busy || (selection ? !feedback.trim() : !changes && (!approve || selected < 0))}
						onClick={apply}>{changes || selection ? <FiMessageSquare aria-hidden="true" /> : <FiCheck aria-hidden="true" />}{actionLabel}</button>
				</div>
			</footer>
		</>}
	</section>;
}
