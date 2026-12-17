import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FiArrowUp, FiX } from "react-icons/fi";
import { activityStatus } from "../activity-labels";
import { appendComposerText } from "../composer-text";
import { useT } from "../i18n";
import type { ClientMessage, OmpActivity, OmpSideTurn, ServerMessage } from "../types";
import { randomUuid } from "../uuid";

type History = Extract<ServerMessage, { type: "omp_btw_history" }>;
type Target = { id: string; label: string };

export function OmpQuestions({ id, a, connected, send, close }: {
	id: string; a: OmpActivity; connected: boolean; send: (m: ClientMessage) => boolean; close: () => void;
}) {
	const t = useT();
	const [target, setTarget] = useState<Target>();
	// Keep the unsent draft of each topic when switching recipients.
	const [drafts, setDrafts] = useState<Record<string, { text: string; inject: boolean }>>({});
	const draftKey = target ? "topic:" + target.id : "new";
	const { text: question, inject } = drafts[draftKey] ?? { text: "", inject: false };
	function setDraft(text: string, inject: boolean) {
		setDrafts(current => {
			const next = { ...current };
			if (text || inject) next[draftKey] = { text, inject };
			else delete next[draftKey];
			return next;
		});
	}
	const [history, setHistory] = useState<History>();
	const historyRequest = useRef<{ requestId: string; append: boolean } | undefined>(undefined);
	const input = useRef<HTMLTextAreaElement>(null);
	const asking = a.questions.some(q => q.status === "running");
	const sendLabel = t(target ? "ompAskAgain" : "activityAsk");
	const requestHistory = (before?: string) => {
		const requestId = randomUuid();
		historyRequest.current = { requestId, append: !!before };
		send({ type: "omp_activity", action: "btw_history", conversationId: id, id: before, requestId });
	};
	useEffect(() => {
		const receiveHistory = (e: Event) => {
			const msg = (e as CustomEvent<History>).detail, req = historyRequest.current;
			if (!req || msg.conversationId !== id || msg.requestId !== req.requestId) return;
			historyRequest.current = undefined;
			setHistory(prev => req.append && prev ? { ...msg, records: [...prev.records, ...msg.records] } : msg);
		};
		window.addEventListener("omp_btw_history", receiveHistory);
		return () => window.removeEventListener("omp_btw_history", receiveHistory);
	}, [id]);
	useLayoutEffect(() => {
		if (target) input.current?.focus();
	}, [target]);
	function reply(turn: OmpSideTurn) {
		return <>
			<p>{turn.inject ? turn.answer.replace(/<inject>([\s\S]*?)<\/inject>/g, "$1") : turn.answer}</p>
			{turn.error && <p role="alert">{turn.error}</p>}
			{turn.inject && <button type="button" className="btn" onClick={() => {
				appendComposerText(id, turn.inject!);
				close();
			}}>{t("ompUseDraft")}</button>}
		</>;
	}
	const follow = (topic: string, label: string) => <button type="button" className="btn" disabled={!connected || asking}
		onClick={() => setTarget({ id: topic, label })}>{t("ompAskAgain")}</button>;
	return <>
		<form className="omp-activity-section activity-composer" onSubmit={e => {
			e.preventDefault();
			if (!connected || !question.trim() || asking) return;
			if (send({ type: "omp_activity", conversationId: id, action: "btw", id: target?.id, text: question, inject })) {
				setDraft("", false); setTarget(undefined); setHistory(undefined); historyRequest.current = undefined;
			}
		}}>
			{target && <div className="activity-recipient">
				<span title={target.label}>{sendLabel} · {target.label}</span>
				<button type="button" className="icon-btn" aria-label={t("cancel")} title={t("cancel")} onClick={() => setTarget(undefined)}><FiX /></button>
			</div>}
			<textarea ref={input} required rows={2} maxLength={16000} value={question} onChange={e => setDraft(e.target.value, inject)}
				aria-label={target ? sendLabel + " · " + target.label : t("ompSideQuestion")}
				placeholder={t(target ? "activityFollowHint" : "activityAskHint")} />
			<div className="omp-activity-actions">
				<label className="omp-check"><input type="checkbox" checked={inject} onChange={e => setDraft(question, e.target.checked)} />{t("ompComposeDraft")}</label>
				<button type="submit" className="activity-send" aria-label={sendLabel} title={sendLabel}
					disabled={!connected || !question.trim() || asking}><FiArrowUp aria-hidden="true" /></button>
			</div>
		</form>
		{a.questions.map(q => <details key={q.id} open className="omp-side-topic">
			<summary>{q.question} ({activityStatus(t, q.status)}){(q.turnCount ?? 0) > 1 && " · " + t("ompMoreTurns", { n: q.turnCount! })}</summary>
			{reply(q)}{q.truncated && <p className="omp-note">{t("ompSideTruncated")}</p>}
			{q.status === "running" ? <button className="btn" disabled={!connected} onClick={() => send({ type: "omp_activity", action: "btw_cancel", conversationId: id, id: q.id })}>{t("cancel")}</button> : follow(q.id, q.question)}
		</details>)}
		{!!a.questions.length && <button className="btn" disabled={!connected} onClick={() => requestHistory()}>{t("ompHistory")} ({a.questionCount ?? a.questions.length})</button>}
		{history && <section className="omp-side-history">
			{history.records.map(record => <details key={record.id}>
				<summary>{record.turns[0].question} · {t("ompMoreTurns", { n: record.turns.length })}</summary>
				{record.turns.map((turn, i) => <section key={i}><strong>{turn.question} ({activityStatus(t, turn.status)})</strong>{reply(turn)}</section>)}
				{follow(record.id, record.turns[0].question)}
			</details>)}
			{history.before && <button className="btn" disabled={!connected} onClick={() => requestHistory(history.before)}>{t("ompEarlierTopics")}</button>}
		</section>}
	</>;
}
