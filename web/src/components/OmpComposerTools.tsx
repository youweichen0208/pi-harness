import { useEffect, useRef, useState } from "react";
import { FiMic, FiMicOff, FiMessageCircle, FiType } from "react-icons/fi";
import type { ClientMessage, ServerMessage } from "../types";
import { useT } from "../i18n";
import { randomUuid } from "../uuid";

type Send = (m: ClientMessage) => boolean;
type Capture = { mode: "dictation" | "live"; id: string; webrtc?: boolean };
type LiveTranscript = { key: string; role: string; text: string; final: boolean };

function waitForIce(pc: RTCPeerConnection, timeoutMs = 4000): Promise<void> {
	if (pc.iceGatheringState === "complete") return Promise.resolve();
	return new Promise(resolve => {
		const timer = window.setTimeout(() => { pc.removeEventListener("icegatheringstatechange", onChange); resolve(); }, timeoutMs);
		const onChange = () => {
			if (pc.iceGatheringState === "complete") {
				window.clearTimeout(timer);
				pc.removeEventListener("icegatheringstatechange", onChange);
				resolve();
			}
		};
		pc.addEventListener("icegatheringstatechange", onChange);
	});
}

export function OmpComposerTools({ conversationId, audio, webRtcAudio, ready, text, cursor, insert, send }: {
	conversationId: string; audio?: boolean; webRtcAudio?: boolean; ready: boolean; text: string; cursor(): number; insert(s: string): void; send: Send;
}) {
	const t = useT();
	const prediction = useRef<{ id: string; text: string; cursor: number; suffix?: string } | null>(null);
	const capture = useRef<Capture | null>(null);
	const peerRef = useRef<RTCPeerConnection | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
	const [, redraw] = useState(0);
	const [draft, setDraft] = useState(""), [recording, setRecording] = useState(false);
	const [livePhase, setLivePhase] = useState(""), [muted, setMuted] = useState(false);
	const [levels, setLevels] = useState<{ input: number; output: number } | null>(null);
	const [transcripts, setTranscripts] = useState<LiveTranscript[]>([]);
	const [liveError, setLiveError] = useState("");

	const teardownWebRtc = () => {
		streamRef.current?.getTracks().forEach(track => track.stop());
		streamRef.current = null;
		peerRef.current?.close();
		peerRef.current = null;
		if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
	};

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
			if (value.event === "live_connected" && value.sdpAnswer && peerRef.current) {
				void peerRef.current.setRemoteDescription({ type: "answer", sdp: value.sdpAnswer }).catch(err => setLiveError(String(err)));
			}
			if (value.event === "live_phase" && value.phase) setLivePhase(value.phase);
			if (value.event === "live_mute" && typeof value.muted === "boolean") setMuted(value.muted);
			if (value.event === "live_levels" && typeof value.inputLevel === "number" && typeof value.outputLevel === "number") {
				setLevels({ input: value.inputLevel, output: value.outputLevel });
			}
			if (value.event === "live_transcript" && value.text) {
				const key = `${value.role ?? "assistant"}:${value.turn ?? 0}`;
				setTranscripts(prev => {
					const item: LiveTranscript = { key, role: value.role ?? "assistant", text: value.text, final: value.final === true };
					const idx = prev.findIndex(x => x.key === key);
					return idx >= 0 ? prev.map((x, i) => i === idx ? item : x) : [...prev.slice(-3), item];
				});
			}
			if (value.error) setLiveError(value.error);
			if (value.event.endsWith("_end")) {
				teardownWebRtc();
				capture.current = null; setRecording(false); setLivePhase(""); setMuted(false); setLevels(null);
			}
		};
		window.addEventListener("omp_prediction_result", predictionResult); window.addEventListener("omp_audio_event", audioEvent);
		return () => {
			window.removeEventListener("omp_prediction_result", predictionResult); window.removeEventListener("omp_audio_event", audioEvent);
			teardownWebRtc();
			const c = capture.current;
			if (c) send({ type: "omp_audio", conversationId, captureId: c.id, action: c.mode === "dictation" ? "dictation_stop" : "live_stop" });
		};
	}, [conversationId, send]);
	useEffect(() => { if (prediction.current && prediction.current.text !== text) feedback(false); }, [text]);
	useEffect(() => {
		if (!ready) {
			teardownWebRtc();
			capture.current = null; prediction.current = null; setRecording(false); setLivePhase(""); setMuted(false); setLevels(null);
		}
	}, [ready]);

	const canWebRtc = !audio && !!webRtcAudio && typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

	async function beginWebRtcLive() {
		const id = randomUuid();
		setLiveError(""); setTranscripts([]); setLivePhase("connecting"); setMuted(false);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			streamRef.current = stream;
			const pc = new RTCPeerConnection();
			peerRef.current = pc;
			for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
			pc.ontrack = ev => {
				if (remoteAudioRef.current && ev.streams[0]) remoteAudioRef.current.srcObject = ev.streams[0];
			};
			const offer = await pc.createOffer({ offerToReceiveAudio: true });
			await pc.setLocalDescription(offer);
			await waitForIce(pc);
			const sdpOffer = pc.localDescription?.sdp ?? offer.sdp ?? "";
			if (!sdpOffer) throw Error("WebRTC offer unavailable");
			if (!send({ type: "omp_audio", captureId: id, conversationId, action: "live_connect", sdpOffer })) {
				teardownWebRtc(); setLivePhase(""); return;
			}
			capture.current = { id, mode: "live", webrtc: true };
			setRecording(true);
		} catch (error) {
			teardownWebRtc(); setLivePhase("");
			setLiveError(error instanceof Error ? error.message : String(error));
		}
	}

	function begin(mode: Capture["mode"]) {
		setLiveError("");
		if (mode === "live" && canWebRtc) { void beginWebRtcLive(); return; }
		const id = randomUuid();
		if (!send({ type: "omp_audio", captureId: id, conversationId, action: mode === "dictation" ? "dictation_start" : "live_start" })) return;
		capture.current = { id, mode }; setRecording(true); setDraft(""); setTranscripts([]); setLivePhase(mode === "live" ? "connecting" : ""); setMuted(false);
	}

	function toggleMute() {
		const c = capture.current;
		if (!c || c.mode !== "live") return;
		const next = !muted;
		setMuted(next);
		streamRef.current?.getAudioTracks().forEach(track => { track.enabled = !next; });
		send({ type: "omp_audio", conversationId, captureId: c.id, action: "live_mute", muted: next });
	}

	function predict() {
		const id = randomUuid(), offset = cursor();
		prediction.current = { id, text, cursor: offset };
		send({ type: "omp_prediction", requestId: id, conversationId, text, cursor: offset });
	}
	const p = prediction.current;
	const latestTranscript = transcripts.at(-1);
	return <div className="omp-composer-tools">
		<audio ref={remoteAudioRef} autoPlay hidden />
		<button type="button" className="icon-btn" aria-label={t("ompPredict")} title={t("ompPredict")} disabled={!ready || !text.trim() || text.length > 16000} onClick={predict}><FiType /></button>
		{p?.suffix && p.text === text && <><button type="button" className="btn" onClick={() => { if (cursor() === p.cursor) { insert(p.suffix!); feedback(true); } else feedback(false); }}>{p.suffix}</button><button type="button" className="icon-btn" aria-label={t("cancel")} onClick={() => feedback(false)}>×</button></>}
		{audio && !recording && <button type="button" className="icon-btn" disabled={!ready} title={t("ompDictate")} aria-label={t("ompDictate")} onClick={() => begin("dictation")}><FiMic /></button>}
		{(audio || canWebRtc) && !recording && <button type="button" className="icon-btn" disabled={!ready} title={t("ompLive")} aria-label={t("ompLive")} onClick={() => begin("live")}><FiMessageCircle /></button>}
		{recording && <>
			{capture.current?.mode === "live" && <button type="button" className="icon-btn" aria-label={t(muted ? "ompLiveUnmute" : "ompLiveMute")} title={t(muted ? "ompLiveUnmute" : "ompLiveMute")} onClick={toggleMute}>{muted ? <FiMicOff /> : <FiMic />}</button>}
			<button type="button" className="btn" onClick={() => {
				teardownWebRtc();
				const c = capture.current;
				if (c) send({ type: "omp_audio", conversationId, captureId: c.id, action: c.mode === "dictation" ? "dictation_stop" : "live_stop" });
			}}>{t("ompStopAudio")}</button>
			{livePhase && <span className="omp-live-phase" role="status">{livePhase}{levels ? ` · ${Math.round(Math.max(levels.input, levels.output) * 100)}%` : ""}</span>}
		</>}
		{latestTranscript && <span className="omp-live-transcript" aria-live="polite">{latestTranscript.role}: {latestTranscript.text}</span>}
		{liveError && <span className="omp-live-error" role="alert">{liveError}</span>}
		{draft && <span aria-live="polite">{draft} {!recording && <button type="button" className="btn" onClick={() => { insert(draft); setDraft(""); }}>{t("ompInsert")}</button>}</span>}
	</div>;
}
