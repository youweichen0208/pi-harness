import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { FiEdit3, FiMic, FiMicOff, FiMessageCircle, FiPlus, FiTerminal, FiType, FiUpload, FiX } from "react-icons/fi";
import { Dropdown, DropdownItem } from "./Dropdown";
import type { ClientMessage, ServerMessage } from "../types";
import { useT } from "../i18n";
import { randomUuid } from "../uuid";

type Send = (m: ClientMessage) => boolean;
type Capture = { mode: "dictation" | "live"; id: string; pending?: boolean; stopping?: boolean; muting?: boolean };
type LiveTranscript = { key: string; role: string; text: string; final: boolean };

function PredictionStatus({ empty }: { empty: boolean }) {
	const t = useT();
	const [waiting, setWaiting] = useState(true);
	useEffect(() => {
		// OMP may return no suffix. Change only the hint and keep accepting a late result.
		if (empty) return;
		const timer = window.setTimeout(() => setWaiting(false), 3000);
		return () => window.clearTimeout(timer);
	}, [empty]);
	return <span role="status">{t(waiting && !empty ? "ompPredicting" : "ompNoPrediction")}</span>;
}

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

export function OmpComposerTools({ conversationId, startLive, audio, webRtcAudio, ready, text, cursor, insert, send, onUpload, onAssociate, renderDraftBar, toolbar, onModeChange }: {
	conversationId: string; audio?: boolean; webRtcAudio?: boolean; ready: boolean; text: string; cursor(): number; insert(s: string): void; send: Send;
	startLive?: Ref<() => boolean>;
	toolbar(add: ReactNode, microphone: ReactNode): ReactNode;
	onModeChange(): void;
	onUpload(): void; onAssociate?: () => void;
	renderDraftBar?: (completion: ReactNode) => ReactNode;
}) {
	const t = useT();
	const [menu, setMenu] = useState(false);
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
		const pc = peerRef.current;
		if (pc) pc.onconnectionstatechange = null;
		streamRef.current?.getTracks().forEach(track => { track.onended = null; track.stop(); });
		streamRef.current = null;
		peerRef.current?.close();
		peerRef.current = null;
		if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
	};

	const clearCapture = () => {
		teardownWebRtc();
		capture.current = null;
		setRecording(false); setLivePhase(""); setMuted(false); setLevels(null);
	};
	const stopCapture = () => {
		const current = capture.current;
		if (!current || current.stopping) return;
		teardownWebRtc();
		if (current.pending) { clearCapture(); return; }
		current.stopping = true;
		redraw(n => n + 1);
		if (!send({ type: "omp_audio", conversationId, captureId: current.id, action: current.mode === "dictation" ? "dictation_stop" : "live_stop" })) clearCapture();
	};
	const failWebRtc = (id: string, reason: unknown) => {
		if (capture.current?.id !== id || capture.current.stopping) return;
		setLiveError(reason instanceof Error ? reason.message : String(reason));
		stopCapture();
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
			const current = capture.current;
			if (value.error) setLiveError(value.error);
			if (value.event === "stop_failed") {
				current.stopping = false;
				redraw(n => n + 1);
				return;
			}
			if (value.event === "start_failed") {
				teardownWebRtc();
				current.stopping = true;
				return;
			}
			if (value.event === "mute_failed") {
				// Do not leave an unconfirmed microphone open.
				current.muting = false;
				stopCapture();
				return;
			}
			if (value.event === "dictation_transcript" || value.event === "dictation_end") setDraft(value.text);
			if (value.event === "live_connected" && value.sdpAnswer && peerRef.current) {
				void peerRef.current.setRemoteDescription({ type: "answer", sdp: value.sdpAnswer }).catch(err => failWebRtc(value.captureId, err));
			}
			if (value.event === "live_phase" && value.phase) {
				setLivePhase(value.phase);
				if (value.phase === "muted") {
					streamRef.current?.getAudioTracks().forEach(track => { track.enabled = false; });
					setMuted(true);
				}
			}
			if (value.event === "live_mute" && typeof value.muted === "boolean" && !current.stopping) {
				current.muting = false;
				const muted = value.muted;
				streamRef.current?.getAudioTracks().forEach(track => { track.enabled = !muted; });
				setMuted(muted);
				redraw(n => n + 1);
			}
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
			if (value.event.endsWith("_end")) clearCapture();
		};
		window.addEventListener("omp_prediction_result", predictionResult); window.addEventListener("omp_audio_event", audioEvent);
		return () => {
			window.removeEventListener("omp_prediction_result", predictionResult); window.removeEventListener("omp_audio_event", audioEvent);
			teardownWebRtc();
			const c = capture.current;
			capture.current = null;
			if (c && !c.pending && !c.stopping) send({ type: "omp_audio", conversationId, captureId: c.id, action: c.mode === "dictation" ? "dictation_stop" : "live_stop" });
		};
	}, [conversationId, send]);
	useEffect(() => { if (prediction.current && prediction.current.text !== text) feedback(false); }, [text]);
	useEffect(() => {
		if (!ready) {
			clearCapture(); prediction.current = null; setMenu(false);
		}
	}, [ready]);

	const canWebRtc = !audio && !!webRtcAudio && typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

	async function beginWebRtcLive() {
		const id = randomUuid();
		const intent: Capture = { id, mode: "live", pending: true };
		capture.current = intent;
		setRecording(true);
		setLiveError(""); setTranscripts([]); setLivePhase("connecting"); setMuted(false);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			// Permission may arrive after cancellation, a disconnect or unmount.
			if (capture.current !== intent) { stream.getTracks().forEach(track => track.stop()); return; }
			streamRef.current = stream;
			for (const track of stream.getAudioTracks()) track.onended = () => {
				if (capture.current === intent) stopCapture();
			};
			const pc = new RTCPeerConnection();
			peerRef.current = pc;
			// Match OMP's WebRTC offer. OMP handles the control traffic over
			// its sideband, so this peer does not interpret data messages.
			pc.createDataChannel("oai-events");
			pc.onconnectionstatechange = () => {
				if (pc.connectionState === "failed") failWebRtc(id, t("ompVoiceDisconnected"));
			};
			for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
			pc.ontrack = ev => {
				if (remoteAudioRef.current && ev.streams[0]) remoteAudioRef.current.srcObject = ev.streams[0];
			};
			const offer = await pc.createOffer({ offerToReceiveAudio: true });
			await pc.setLocalDescription(offer);
			await waitForIce(pc);
			if (capture.current !== intent) return;
			const sdpOffer = pc.localDescription?.sdp ?? offer.sdp ?? "";
			if (!sdpOffer) throw Error("WebRTC offer unavailable");
			if (!send({ type: "omp_audio", captureId: id, conversationId, action: "live_connect", sdpOffer })) {
				clearCapture(); return;
			}
			intent.pending = false;
			setLivePhase("connecting");
			redraw(n => n + 1);
		} catch (error) {
			failWebRtc(id, error);
		}
	}

	function begin(mode: Capture["mode"]) {
		if (capture.current) return;
		setLiveError("");
		if (mode === "live" && canWebRtc) { void beginWebRtcLive(); return; }
		const id = randomUuid();
		if (!send({ type: "omp_audio", captureId: id, conversationId, action: mode === "dictation" ? "dictation_start" : "live_start" })) return;
		capture.current = { id, mode }; setRecording(true); setDraft(""); setTranscripts([]); setLivePhase(mode === "live" ? "connecting" : ""); setMuted(false);
	}

	useImperativeHandle(startLive, () => () => {
		if (!ready || capture.current || !audio && !canWebRtc) return false;
		begin("live");
		return !!capture.current;
	});

	function toggleMute() {
		const c = capture.current;
		if (!c || c.mode !== "live" || c.pending || c.stopping || c.muting) return;
		const next = !muted;
		// Silence immediately. Only the matching OMP acknowledgement
		// can enable the browser track again.
		if (next) streamRef.current?.getAudioTracks().forEach(track => { track.enabled = false; });
		c.muting = true;
		redraw(n => n + 1);
		if (!send({ type: "omp_audio", conversationId, captureId: c.id, action: "live_mute", muted: next })) stopCapture();
	}

	function predict() {
		const id = randomUuid(), offset = cursor();
		if (send({ type: "omp_prediction", requestId: id, conversationId, text, cursor: offset })) {
			prediction.current = { id, text, cursor: offset };
			redraw(n => n + 1);
		}
	}
	const p = ready && prediction.current?.text === text ? prediction.current : null;
	const latestTranscript = transcripts.at(-1);
	const suggestion = p?.suffix;
	const canPredict = ready && text.length <= 16000 && !!text.trim();
	const choose = (action: () => void) => () => { setMenu(false); action(); };
	const voiceTitle = t(recording ? "ompStopAudio" : audio ? "ompDictate" : canWebRtc ? "ompLive" : "composerVoiceUnavailable");
	return <>
		<audio ref={remoteAudioRef} autoPlay hidden />
		{renderDraftBar?.(
			<button type="button" className="composer-complete" disabled={!canPredict} onClick={predict}>
				<FiEdit3 aria-hidden="true" />{t("ompPredict")}
			</button>
		)}
		{(p || recording || latestTranscript || liveError || draft) && <div className="omp-composer-feedback">
			{p && <>
				{suggestion ? <button type="button" className="btn composer-suggestion" onClick={() => {
					if (cursor() === p.cursor) { insert(suggestion); feedback(true); }
					else feedback(false);
				}}>
					<span className="composer-suggestion-text">{suggestion}</span>
					<span>{t("ompInsert")}</span>
				</button> : <PredictionStatus key={p.id} empty={suggestion === ""} />}
				<button type="button" className="icon-btn" aria-label={t("cancel")} onClick={() => feedback(false)}><FiX aria-hidden="true" /></button>
			</>}
			{recording && <>
				{capture.current?.mode === "live" && !capture.current.pending && <button type="button" className="icon-btn" aria-label={t(muted ? "ompLiveUnmute" : "ompLiveMute")} title={t(muted ? "ompLiveUnmute" : "ompLiveMute")} disabled={capture.current.muting || capture.current.stopping} onClick={toggleMute}>{muted ? <FiMicOff /> : <FiMic />}</button>}
				{livePhase && <span className="omp-live-phase" role="status">{livePhase}{levels ? ` · ${Math.round(Math.max(levels.input, levels.output) * 100)}%` : ""}</span>}
			</>}
			{latestTranscript && <span className="omp-live-transcript" aria-live="polite">{latestTranscript.role}: {latestTranscript.text}</span>}
			{liveError && <span className="omp-live-error" role="alert">{liveError}</span>}
			{draft && <span aria-live="polite">{draft} {!recording && <button type="button" className="btn" onClick={() => { insert(draft); setDraft(""); }}>{t("ompInsert")}</button>}</span>}
		</div>}
		{toolbar(<div className="composer-tools-menu">
			<Dropdown direction="up" align="left" keyboardNavigation open={menu} onOpenChange={setMenu}
				triggerClassName="composer-tools-trigger" triggerTitle={t("composerTools")} trigger={<FiPlus aria-label={t("composerTools")} />}>
				<DropdownItem disabled={!ready} onClick={choose(onUpload)}><FiUpload aria-hidden="true" />{t("remoteUploadFile")}</DropdownItem>
				<DropdownItem onClick={choose(onModeChange)}>{renderDraftBar ? <FiMessageCircle aria-hidden="true" /> : <FiEdit3 aria-hidden="true" />}{t(renderDraftBar ? "composerModeChat" : "composerModeDraft")}</DropdownItem>
				{onAssociate && <DropdownItem onClick={choose(onAssociate)}><FiTerminal aria-hidden="true" />{t("remoteNodeAssociate")}…</DropdownItem>}
				{!renderDraftBar && <DropdownItem disabled={!canPredict} onClick={choose(predict)}><FiType aria-hidden="true" />{t("ompPredict")}</DropdownItem>}
				{audio && !recording && <DropdownItem disabled={!ready} onClick={choose(() => begin("live"))}><FiMessageCircle aria-hidden="true" />{t("ompLive")}</DropdownItem>}
			</Dropdown>
		</div>,
		<button type="button" className="composer-mic" aria-label={voiceTitle} title={voiceTitle} aria-pressed={recording}
			disabled={!ready || (!recording && !audio && !canWebRtc) || !!capture.current?.stopping}
			onClick={() => recording ? stopCapture() : begin(audio ? "dictation" : "live")}>
			{recording ? <FiMicOff /> : <FiMic />}
		</button>)}
	</>;
}
