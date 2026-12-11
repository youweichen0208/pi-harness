import { useEffect, useState } from "react";
import { FiX } from "react-icons/fi";
import type { ClientMessage, ServerMessage, UiState } from "../types";
import { useT } from "../i18n";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";

type Action = Extract<ClientMessage, { type: "omp_activity" }>["action"];
export function OmpActivity({ state, connected, send }: { state: UiState | null; connected: boolean; send: (m: ClientMessage) => boolean }) {
	const t = useT(), id = state?.conversationId;
	const [open, setOpen] = useState(false), [question, setQuestion] = useState(""), [target, setTarget] = useState("");
	const [transcript, setTranscript] = useState<Extract<ServerMessage, { type: "omp_subagent_transcript" }>>();
	const ref = useDialogFocus<HTMLElement>(open);
	useEffect(() => {
		setOpen(false); setQuestion(""); setTarget(""); setTranscript(undefined);
		const show = (e: Event) => { if (!(e instanceof CustomEvent) || e.detail.conversationId === id) setOpen(true); };
		const receive = (e: Event) => { const msg = (e as CustomEvent).detail; if (msg.conversationId === id) setTranscript(msg); };
		window.addEventListener("omp_activity_open", show); window.addEventListener("omp_subagent_transcript", receive);
		return () => { window.removeEventListener("omp_activity_open", show); window.removeEventListener("omp_subagent_transcript", receive); };
	}, [id]);
	useEffect(() => {
		if (!open || !id) return;
		if (connected) send({ type: "omp_activity", action: "refresh", conversationId: id });
		const key = (e: KeyboardEvent) => { if (e.key === "Escape" && isTopDialog(ref.current)) setOpen(false); };
		document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
	}, [open, connected, id, send, ref]);
	const a = state?.omp?.activity;
	if (!open || !id || !a || state.wiki) return null;
	const action = (action: Action, item?: string, text?: string) => send({ type: "omp_activity", conversationId: id, action, id: item, text });
	return <div className="modal-backdrop"><section className="modal" ref={ref} role="dialog" aria-modal="true" aria-labelledby="omp-activity-title" tabIndex={-1}>
		<div className="modal-head"><h2 id="omp-activity-title">{t("ompActivity")}</h2><button className="icon-btn" aria-label={t("close")} onClick={() => setOpen(false)}><FiX /></button></div>
		<div className="modal-body omp-activity"><p role="status">{t(a.compacting ? "ompCompacting" : a.retrying ? "ompRetrying" : a.pending ? "ompPending" : state.isStreaming ? "ompRunning" : "ompSettled")}</p>
			<button className="btn" disabled={!connected || state.isStreaming} onClick={() => action("compact")}>{t("ompCompact")}</button>
			{a.todos.length > 0 && <ul>{a.todos.map((task, i) => <li key={i}>{task.phase} · {task.text} ({task.status})</li>)}</ul>}
			{a.agents.map(agent => <article key={agent.id}><h3>{agent.name} · {agent.id}</h3><p>{agent.task} ({agent.status})</p>
				<button className="btn" onClick={() => action("transcript", agent.id)}>{t("ompTranscript")}</button>
				<button className="btn" onClick={() => setTarget(agent.id)}>{t("ompSteer")}</button>
				<button className="btn" onClick={() => action("cancel", agent.id)}>{t("cancel")}</button></article>)}
			{transcript && <details open><summary>{transcript.subagentId}</summary>{transcript.messages.map(m => <p key={m.id}>{m.role} · {m.content.flatMap(b => b.type === "text" ? [b.text] : []).join("\n")}</p>)}</details>}
			<form onSubmit={e => { e.preventDefault(); if (action(target ? "steer" : "btw", target || undefined, question)) { setQuestion(""); setTarget(""); } }}>
				<label>{target ? t("ompSteer") + " · " + target : t("ompSideQuestion")}<textarea required maxLength={16000} value={question} onChange={e => setQuestion(e.target.value)} /></label>
				<button className="btn primary" disabled={!connected || !question.trim()}>{t("ok")}</button>{target && <button type="button" className="btn" onClick={() => setTarget("")}>{t("cancel")}</button>}
			</form>
			{a.questions.map(q => <details key={q.id} open><summary>{q.question} ({q.status})</summary><p>{q.answer}</p>{q.status === "running" && <button className="btn" onClick={() => action("btw_cancel", q.id)}>{t("cancel")}</button>}</details>)}
			<details><summary>{t("ompEvents")}</summary><ol>{[...a.events].reverse().map((e,i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString()}</time> · <code>{e.name}</code></li>)}</ol></details>
		</div></section></div>;
}
