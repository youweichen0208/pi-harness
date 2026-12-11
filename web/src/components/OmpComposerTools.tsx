import { useEffect, useRef, useState } from "react";
import { FiMic, FiMessageCircle, FiType } from "react-icons/fi";
import type { ClientMessage, ServerMessage } from "../types";
import { useT } from "../i18n";
import { randomUuid } from "../uuid";

type Send = (m: ClientMessage) => boolean;
type Capture = { mode: "dictation" | "live"; id: string };
export function OmpComposerTools({ conversationId, audio, ready, text, cursor, insert, send }: {
	conversationId: string; audio?: boolean; ready: boolean; text: string; cursor(): number; insert(s: string): void; send: Send;
}) {
	const t = useT();
	const prediction = useRef<{ id: string; text: string; cursor: number; suffix?: string } | null>(null);
	const capture = useRef<Capture | null>(null);
	const [, redraw] = useState(0);
	const [draft, setDraft] = useState(""), [recording, setRecording] = useState(false);
	const feedback = (accepted: boolean) => {
		const p = prediction.current;
		if (p?.suffix) send({ type: "omp_prediction", requestId: p.id, conversationId, text: p.text, cursor: p.cursor, feedback: { accepted, suggestion: p.suffix } });
		prediction.current = null; redraw(n => n + 1);
	};
	useEffect(() => {
		const predictionResult = (e: Event) => {
			const value = (e as CustomEvent<Extract<ServerMessage,{type:"omp_prediction_result"}>>).detail;
			if (value.conversationId !== conversationId || prediction.current?.id !== value.requestId) return;
			prediction.current.suffix = value.suffix; redraw(n => n + 1);
		};
		const audioEvent = (e: Event) => {
			const value = (e as CustomEvent<Extract<ServerMessage,{type:"omp_audio_event"}>>).detail;
			if (value.conversationId !== conversationId || capture.current?.id !== value.captureId) return;
			if (value.event === "dictation_transcript" || value.event === "dictation_end") setDraft(value.text);
			if (value.event.endsWith("_end")) { capture.current = null; setRecording(false); }
		};
		window.addEventListener("omp_prediction_result", predictionResult); window.addEventListener("omp_audio_event", audioEvent);
		return () => {
			window.removeEventListener("omp_prediction_result", predictionResult); window.removeEventListener("omp_audio_event", audioEvent);
			const c = capture.current;
			if (c) send({ type: "omp_audio", conversationId, captureId: c.id, action: c.mode === "dictation" ? "dictation_stop" : "live_stop" });
		};
	}, [conversationId, send]);
	useEffect(() => { if (prediction.current && prediction.current.text !== text) feedback(false); }, [text]);
	useEffect(() => { if (!ready) { capture.current = null; prediction.current = null; setRecording(false); } }, [ready]);
	function begin(mode: Capture["mode"]) {
		const id = randomUuid();
		if (!send({ type: "omp_audio", captureId: id, conversationId, action: mode === "dictation" ? "dictation_start" : "live_start" })) return;
		capture.current = { id, mode }; setRecording(true); setDraft("");
	}
	function predict() {
		const id = randomUuid(), offset = cursor();
		prediction.current = { id, text, cursor: offset };
		send({ type: "omp_prediction", requestId: id, conversationId, text, cursor: offset });
	}
	const p = prediction.current;
	return <div className="omp-composer-tools">
		<button type="button" className="icon-btn" aria-label={t("ompPredict")} title={t("ompPredict")} disabled={!ready || !text.trim() || text.length > 16000} onClick={predict}><FiType /></button>
		{p?.suffix && p.text === text && <><button type="button" className="btn" onClick={() => { if (cursor() === p.cursor) { insert(p.suffix!); feedback(true); } else feedback(false); }}>{p.suffix}</button><button className="icon-btn" aria-label={t("cancel")} onClick={() => feedback(false)}>×</button></>}
		{audio && !recording && <><button className="icon-btn" disabled={!ready} title={t("ompDictate")} aria-label={t("ompDictate")} onClick={() => begin("dictation")}><FiMic /></button><button className="icon-btn" disabled={!ready} title={t("ompLive")} aria-label={t("ompLive")} onClick={() => begin("live")}><FiMessageCircle /></button></>}
		{recording && <button className="btn" onClick={() => { const c = capture.current; if (c) send({ type: "omp_audio", conversationId, captureId: c.id, action: c.mode === "dictation" ? "dictation_stop" : "live_stop" }); }}>{t("ompStopAudio")}</button>}
		{draft && <span aria-live="polite">{draft} {!recording && <button className="btn" onClick={() => { insert(draft); setDraft(""); }}>{t("ompInsert")}</button>}</span>}
	</div>;
}
