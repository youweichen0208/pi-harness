import { preview as available } from "../preview";
import { buildTranscript, streamTranscript } from "../chat-transcript";
import { ThinkingLabel } from "./ThinkingLabel";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { usePlaygroundHost } from "../playground-context";
import { editPlaygroundQuestion, openPlaygroundChat, playgroundChatRequest, sendPlaygroundQuestion, usePlaygroundChat } from "../playground-chat-store";
import type { PlaygroundChatContext, UiMessage } from "../types";
import { Markdown } from "./Markdown";
import { Message } from "./Message";
import { AssistantModelPicker } from "./AssistantModelPicker";
import { FiArrowUp, FiClock, FiCode, FiPlus, FiSliders, FiTerminal } from "react-icons/fi";
import { ComposerScene } from "./ComposerScene";
import { WelcomeMotto } from "./WelcomeMotto";
import { CopyButton } from "./copy-button";

const emptyMap = new Map();
function ChatMessage({ message, streaming = false, thinkingWrap = false }: { message: UiMessage; streaming?: boolean; thinkingWrap?: boolean }) {
	let content = message.content;
	if (message.role === "user") content = content.map(block => {
		if (block.type !== "text") return block;
		try { const parsed = JSON.parse(String(block.text)); return { type: "text" as const, text: parsed.question ?? block.text }; } catch { return block; }
	});
	const visible = { ...message, content: content.filter(b => b.type === "text" || b.type === "thinking" || b.type === "serverTool") };
	const model = streaming ? streamTranscript(buildTranscript([]), visible) : buildTranscript([visible]);
	return <Message message={visible} parts={model.parts.get(message.id)} liveOutputs={emptyMap} toolStatuses={emptyMap} streaming={streaming} live={streaming} isLast={streaming} thinkingWrap={thinkingWrap} />;

}
export function PlaygroundChat(props: Parameters<typeof LivePlaygroundChat>[0]) {
	const t = useT();
	return available.playground ? <LivePlaygroundChat {...props} /> : <section className="pg-chat wiki-assistant">
		<header>{t("pgChatAsk")}</header>
		<p className="panel-empty">{t("previewDisabled")}</p>
	</section>;
}
function LivePlaygroundChat({ context, apply }: { context: PlaygroundChatContext; apply: (base: string, code: string) => boolean }) {
	const t = useT();
	const host = usePlaygroundHost();
	const { state, draft, pending, switching, error, connected } = usePlaygroundChat();
	const [dismissed, setDismissed] = useState<string[]>([]);
	const [historyOpen, setHistoryOpen] = useState(false);
	const input = useRef<HTMLTextAreaElement>(null);
	const messages = useRef<HTMLDivElement>(null);
	const followOutput = useRef(true);
	useLayoutEffect(() => { followOutput.current = true; }, [state?.id]);
	useLayoutEffect(() => {
		if (followOutput.current && messages.current) messages.current.scrollTop = messages.current.scrollHeight;
	}, [state?.messages, state?.streaming]);
	useLayoutEffect(() => { if (input.current) { input.current.style.height = "auto"; input.current.style.height = Math.min(input.current.scrollHeight, 120) + "px"; } }, [draft]);
	const [applyError, setApplyError] = useState(false);
	useEffect(() => { openPlaygroundChat(); }, []);
	const modelReady = !!state?.model && state.models.some(m => m.provider === state.model!.provider && m.id === state.model!.id);
	const locked = !connected || !!pending || !!switching || !!state?.running;
	const empty = !state?.messages.some(m => m.role === "user" || m.role === "assistant") && !state?.streaming;
	return <section className="pg-chat wiki-assistant">
		<header className="wiki-assistant-header">
			<img className="wiki-assistant-mark" src="/icon/1a-mark.svg" alt="" /><strong>{t("pgChatAsk")}</strong>
			<button className="pg-chat-icon" title={t("pgChatNew")} aria-label={t("pgChatNew")} disabled={locked} onClick={() => playgroundChatRequest("new")}><FiPlus /></button>
			<button className="pg-chat-icon" title={t("pgChatHistory")} aria-label={t("pgChatHistory")} aria-expanded={historyOpen} aria-controls="pg-chat-history" onClick={() => setHistoryOpen(!historyOpen)}><FiClock /></button>
		</header>
		{historyOpen && <div id="pg-chat-history" className="pg-chat-history">
			<label>{t("pgChatHistory")}<select autoFocus value={state?.id ?? ""} disabled={locked} onKeyDown={e => { if (e.key === "Escape") { setHistoryOpen(false); } }} onChange={e => { playgroundChatRequest("switch", { targetId: e.target.value }); setHistoryOpen(false); }}>{state?.history.map(h => <option key={h.id} value={h.id}>{h.title}</option>)}</select></label>
		</div>}
		<div ref={messages} onScroll={e => { const el = e.currentTarget; followOutput.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }} className={`messages pg-chat-messages ${empty ? "is-empty" : ""}`} aria-live="polite">
			{empty && <div className="pg-chat-welcome"><WelcomeMotto /></div>}
			{state?.interrupted && <p role="status">{t("pgChatInterrupted")}</p>}
			{state?.messages.filter(m => m.role === "user" || m.role === "assistant").map((m, i) => <ChatMessage key={i} message={m} thinkingWrap={!!host.thinkingWrap} />)}
			{state?.streaming && <ChatMessage message={state.streaming} streaming thinkingWrap={!!host.thinkingWrap} />}
			{state?.proposals.filter(p => !dismissed.includes(p.id)).map(p => <article className="pg-chat-proposal" key={p.id}>
				<Markdown text={p.explanation} />
				<details><summary>{t("pgChatDiff")}</summary><div className="change-lines">
					{p.base.split("\n").map((line, i) => <div className="change-line del" key={`old${i}`}><span className="change-marker">−</span><code>{line}</code></div>)}
					{p.code.split("\n").map((line, i) => <div className="change-line add" key={`new${i}`}><span className="change-marker">+</span><code>{line}</code></div>)}
				</div></details>
				<CopyButton text={p.code} />
				{context.code !== p.base && <p>{t("pgChatStaleProposal")}</p>}
				<button className="btn primary" disabled={context.code !== p.base} onClick={() => {
					if (apply(p.base, p.code)) setDismissed(items => [...items, p.id]); else setApplyError(true);
				}}>{t("pgChatApply")}</button>
				<button className="btn" onClick={() => setDismissed(items => [...items, p.id])}>{t("pgChatIgnore")}</button>
			</article>)}
		</div>
		{(error || state?.error || applyError) && <p role="alert">{applyError ? t("pgChatStaleProposal") : error === "pgChatUnconfirmed" ? t("pgChatUnconfirmed") : error === "Error: pgChatModelUnavailable" ? t("pgChatModelUnavailable") : error || state?.error}</p>}
		{state && !modelReady && <p className="pg-model-help" role="status">
			{t("pgChatModelUnavailable")}
			{host.manageModels && <button type="button" disabled={locked} onClick={() => host.manageModels?.()}>{t("modelSetup")}</button>}
		</p>}
		<div className="inputbar pg-chat-inputbar"><div className={`inputbox ${draft ? "has-draft" : ""}`}>
		<ComposerScene />
		<div className="pg-chat-references">
			<details name="pg-reference"><summary><FiCode aria-hidden="true" />{t("pgChatCode")}</summary><pre>{context.code}</pre></details>
			<details name="pg-reference"><summary><FiSliders aria-hidden="true" />{t("pgTestCases")}</summary><pre>{context.parameters}</pre></details>
			<details name="pg-reference"><summary><FiTerminal aria-hidden="true" />{t("pgChatOutput")}{context.partial ? ` · ${t("pgChatPartial")}` : ""}{context.stale ? ` · ${t("pgChatStale")}` : ""}{context.truncated ? ` · ${t("pgChatTruncated")}` : ""}</summary><pre>{context.output || t("pgNoOutput")}</pre></details>
		</div>
		<div className="inputbox-row"><textarea ref={input} rows={1} className="chat-prompt-field" id="pg-chat-input" aria-label={t("pgChatAsk")} placeholder={t("pgChatComposerPlaceholder")} value={draft} onChange={e => editPlaygroundQuestion(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sendPlaygroundQuestion(context); } }} /></div>
		<div className="input-tools">
			<div className="input-tools-left">
			<AssistantModelPicker label={t(switching ? "pgChatSwitchingModel" : "pgChatModel")} current={switching ? undefined : state?.model} models={state?.models} disabled={locked}
				setup={host.manageModels} select={({ provider, id }) => playgroundChatRequest("model", { model: { provider, id } })} />
			<ThinkingLabel status={state?.thinkingStatus} />
			</div><div className="input-tools-right"><div className="inputbox-actions">
			{state?.running ? <button className="btn composer-action stop" title={t("playgroundStop")} aria-label={t("playgroundStop")} disabled={!connected} onClick={() => playgroundChatRequest("stop")}><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="3" /></svg></button> : <button className="btn composer-action send" title={t("pgChatSend")} aria-label={t("pgChatSend")} disabled={locked || !modelReady || !draft.trim()} onClick={() => sendPlaygroundQuestion(context)}><FiArrowUp strokeWidth={3} aria-hidden="true" /></button>}
			</div></div>
		</div>
		</div></div>
	</section>;
}
