import { preview as available } from "../preview";
import { ThinkingLabel } from "./ThinkingLabel";
import { FiArrowUp, FiTerminal } from "react-icons/fi";
import { AssistantModelPicker } from "./AssistantModelPicker";
import { ComposerScene } from "./ComposerScene";
import { memo, useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ConversationWorkingStatus } from "./WorkingStatus";
import { UsagePopover } from "./UsagePopover";
import ReactMarkdown from "react-markdown";
import { Dropdown } from "./Dropdown";
import remarkGfm from "remark-gfm";
import { useT } from "../i18n";
import type { NodeAgentState, ServerMessage, UiMessage } from "../types";

const RemoteMarkdown = memo(function RemoteMarkdown({ text }: { text: string }) { return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => /^https?:\/\//.test(href ?? "") ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>, img: ({ alt }) => <span>{alt}</span>, th: ({ children }) => <th>{children}</th>, td: ({ children }) => <td>{children}</td> }}>{text}</ReactMarkdown>; });

type Request = (action: string, nodeId?: string, payload?: Record<string, unknown>, terminalId?: string, conversationId?: string) => string | null;
export function NodeAgentPanel(props: Parameters<typeof LiveNodeAgentPanel>[0]) {
	const t = useT();
	return available.ssh ? <LiveNodeAgentPanel {...props} /> : <section className="node-agent-panel">
		<header>{t("nodeAgentTitle")}</header>
		<p className="panel-empty">{t("previewDisabled")}</p>
	</section>;
}
function LiveNodeAgentPanel({ nodeId, defaultDir, connected, agent, request, draft, setDraft, consumedEditors, onViewTerminal, thinkingWrap, manageModels }: { manageModels?: () => void; onViewTerminal: (terminalId: string, commandId: string) => void; draft: string; setDraft: Dispatch<SetStateAction<string>>; consumedEditors: Record<string, string>; nodeId: string; defaultDir: string; connected: boolean; agent?: NodeAgentState; request: Request; thinkingWrap?: boolean }) {
	const t = useT();
	const refreshUsage = useCallback(() => { if (connected && agent?.phase === "ready") request("agent_status", nodeId, undefined, undefined, agent.id); }, [request, nodeId, connected, agent?.id, agent?.phase]);
	const [cwd, setCwd] = useState(defaultDir);
	const [pending, setPending] = useState<Record<string, { action: string; text?: string }>>({}), [error, setError] = useState("");
	const [answer, setAnswer] = useState("");
	const [actionsOpen, setActionsOpen] = useState(false);
	const [queue, setQueue] = useState<"followUp" | "steer">("followUp");
	const feed = useRef<HTMLDivElement>(null), follow = useRef(true);
	const dialog = agent?.dialogs[0];
	const busy = Object.keys(pending).length > 0;
	const dialogBusy = Object.values(pending).some(task => task.action === "agent_dialog");
	useEffect(() => { setAnswer(dialog?.prefill ?? ""); }, [dialog?.id]);
	useEffect(() => {
		if (agent?.editorText && consumedEditors[nodeId] !== agent.editorText.id) { consumedEditors[nodeId] = agent.editorText.id; setDraft(agent.editorText.text); }
	}, [agent?.editorText]);
	useEffect(() => {
		if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
	}, [agent?.messages, agent?.streamingMessage, agent?.tools]);
	useEffect(() => {
		const listener = (event: Event) => {
			const message = (event as CustomEvent<Extract<ServerMessage, { type: "node_event" }>>).detail;
			const task = message.requestId ? pending[message.requestId] : undefined;
			if (message.nodeId !== nodeId || !task) return;
			if (message.event === "failure") { setError(String(message.data?.message ?? "")); setPending(all => { const next = { ...all }; delete next[message.requestId!]; return next; }); }
			if (message.event === "result") { if (task.text !== undefined) setDraft(current => current === task.text ? "" : current); setPending(all => { const next = { ...all }; delete next[message.requestId!]; return next; }); }
		};
		window.addEventListener("pi-node-event", listener); return () => window.removeEventListener("pi-node-event", listener);
	}, [nodeId, pending]);
	useEffect(() => { if (!connected) setPending({}); }, [connected]);
	const act = (action: string, payload?: Record<string, unknown>, text?: string) => {
		setError("");
		const id = request(action, nodeId, payload, undefined, agent?.id);
		if (id) setPending(all => ({ ...all, [id]: { action, text } })); else setError(t("nodeAgentOffline"));
	};
	const ready = connected && agent?.phase === "ready";
	const needsModel = ready && !agent.model;
	const canSend = ready && !!agent.model && !busy && !!draft.trim();
	const failure = error || (needsModel && !agent.models.length ? undefined : agent?.error);
	const submit = () => {
		if (!canSend) return;
		follow.current = true;
		act("agent_prompt", { text: draft, ...(agent.running ? { queue } : {}) }, draft);
	};
	const messages = [...(agent?.messages ?? []), ...(agent?.streamingMessage ? [agent.streamingMessage] : [])];
	const results = new Map(messages.filter(m => m.role === "toolResult").map(m => [m.toolCallId, m]));
	// A settled turn whose last reply is thinking only otherwise looks stuck (#74).
	const lastReply = messages.findLast(m => m.role !== "toolResult");
	const thinkingOnly = !!agent && !agent.running && lastReply?.role === "assistant" && !lastReply.errorMessage
		&& lastReply.content.some(block => block.type === "thinking")
		&& !lastReply.content.some(block => block.type === "toolCall" || block.type === "image" || "text" in block && typeof block.text === "string" && block.text.trim());
	const showMessage = (message: UiMessage) => <article key={message.id} className={`node-agent-message ${message.role}`}><small className="node-agent-author" title={message.role === "assistant" ? [message.model, message.thinkingLevel].filter(Boolean).join(" · ") : undefined}>{message.role === "user" ? t("nodeAgentYou") : <><img src="./brand-mark.svg" alt="" />{t("role.assistant")}</>}</small>{message.errorMessage && <p role="alert" className="node-agent-error">{message.errorMessage}</p>}{message.content.map((block, index) => {
		if (block.type === "text" && "text" in block && typeof block.text === "string") return <div className="md" key={index}><RemoteMarkdown text={block.text} /></div>;
		if (block.type === "thinking" && "thinking" in block && typeof block.thinking === "string") return <details key={index} className="node-agent-thinking" open={thinkingWrap || undefined}><summary>{block.redacted ? t("thinkingRedacted") : t("nodeAgentThinking")}{block.truncated ? ` · ${t("truncated")}` : ""}</summary>{block.thinking && <pre>{block.thinking}</pre>}</details>;
		if (block.type === "serverTool" && "name" in block && typeof block.name === "string") return <details key={index} className="node-agent-tool"><summary><code>{block.name}</code></summary>{"preview" in block && typeof block.preview === "string" && block.preview && <pre>{block.preview}</pre>}</details>;
		if (block.type === "toolCall" && "id" in block && "name" in block) {
			const result = results.get(String(block.id)), status = agent?.tools.find(tool => tool.id === block.id);
			if (block.name === "remote_command") {
				let command = String(block.argumentsText ?? "");
				try { command = JSON.parse(command).command ?? command; } catch { /* streaming arguments */ }
				const details = (agent?.terminalCommands?.find(item => item.commandId === block.id) ?? result?.details) as { terminalId?: string; commandId?: string; lines?: number } | undefined;
				return <div key={index} className="node-command-result"><div><span>{result?.isError || status?.isError ? "✗" : result ? "✓" : "…"}</span><code>{command}</code><small>{result?.isError || status?.isError ? t("error") : result && details?.lines !== undefined ? t("nodeOutputLines", { n: details.lines }) : t(result ? "done" : agent?.running ? "running" : "toolQueued")}</small></div>{details?.terminalId && details.commandId && <button type="button" onClick={() => onViewTerminal(details.terminalId!, details.commandId!)}>{t("nodeViewTerminal")} ↗</button>}{result?.isError && <pre>{result.content.map(part => "text" in part ? String(part.text) : "").join("\n")}</pre>}</div>;
			}
			return <details key={index} className="node-agent-tool"><summary><code>{String(block.name)}</code><span>{t(result?.isError || status?.isError ? "error" : result || status && !status.running ? "done" : agent?.running ? "running" : "toolQueued")}</span></summary><pre>{String(block.argumentsText ?? "")}</pre>{result?.content.map((part, i) => "text" in part && typeof part.text === "string" ? <pre key={i}>{part.text}</pre> : null)}</details>;
		}
		if (block.type === "image" && "dataUrl" in block && typeof block.dataUrl === "string" && block.dataUrl.startsWith("data:image/")) return <img key={index} src={block.dataUrl} alt={t("toolResultImage")} />;
		return null;
	})}</article>;
	return <section className="node-agent" aria-label={t("nodeAgentTitle")}>
		<header>
			<div className="node-agent-heading"><strong>{t("nodeAgentTitle")}</strong><small>{t("nodeAgentRemote")}</small></div>
			{agent?.phase === "ready" && <Dropdown keyboardNavigation open={actionsOpen} onOpenChange={setActionsOpen}
				trigger={<span>{t("nodeAgentActions")}</span>}>
				<button type="button" className="dd-item" disabled={busy || agent.running || !connected || !agent.model}
					onClick={() => { setActionsOpen(false); act("agent_new"); }}>{t("nodeAgentNew")}</button>
				<button type="button" className="dd-item" disabled={!connected}
					onClick={() => { setActionsOpen(false); act("agent_close"); }}>{t("nodeAgentClose")}</button>
			</Dropdown>}
		</header>
		{agent?.phase === "closed" && <div className="node-agent-setup">
			<p>{t("nodeAgentSetup")}</p>
			{manageModels && <button type="button" onClick={() => manageModels()}>{t("modelSetup")}</button>}
			<label>{t("nodeDefaultDir")}<input value={cwd} onChange={e => setCwd(e.target.value)} /></label>
			<button type="button" disabled={!connected || busy} onClick={() => act("agent_start", { cwd })}>
				{busy ? t("nodeAgentStarting") : t("nodeAgentStart")}
			</button>
		</div>}
		{connected && (!agent || agent.phase === "starting") && <p role="status">{t("nodeAgentStarting")}</p>}
		{!connected && <p role="status">{t("nodeAgentOffline")}</p>}
		{failure && <p role="alert" className="node-agent-error">{failure}</p>}
		{agent?.notice && <p role="status" className="node-muted">{agent.notice}</p>}
		<div className="node-agent-feed" ref={feed} onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100; }}>
			{ready && !messages.length && <div className="node-agent-welcome">
				<FiTerminal aria-hidden="true" />
				<strong>{t(needsModel ? "nodeAgentNoModel" : "nodeAgentWelcome")}</strong>
				<p>{t(needsModel ? "nodeAgentNoModelHint" : "nodeAgentWelcomeHint")}</p>
				{needsModel && manageModels && <button type="button" className="node-primary" onClick={() => manageModels()}>{t("modelSetup")}</button>}
			</div>}
			{messages.filter(m => m.role !== "toolResult" && (m.errorMessage || m.content.some(block => block.type === "toolCall" || block.type === "image" || block.type === "serverTool" || (block.type === "thinking" && !!block.redacted) || "text" in block && typeof block.text === "string" && block.text.trim() || "thinking" in block && typeof block.thinking === "string" && block.thinking.trim()))).map(showMessage)}{thinkingOnly && <p className="node-agent-thinking-only" role="status">{t("nodeAgentThinkingOnly", { reason: lastReply?.stopReason === "length" ? t("nodeAgentThinkingOnlyLength") : "" })}</p>}{agent?.running && connected && <ConversationWorkingStatus
			state={{ conversationId: agent.id, messages: agent.messages, streamingMessage: agent.streamingMessage ?? null, isStreaming: agent.running }}
			connected={connected} silenceNotified={false}
			toolStatuses={new Map(agent.tools.map(tool => [tool.id, { toolCallId: tool.id, toolName: tool.name, running: tool.running, isError: tool.isError }]))}
			onStop={() => act("agent_abort")}
		/>}</div>
		{dialog && <form className="node-agent-dialog" onSubmit={e => { e.preventDefault(); act("agent_dialog", { id: dialog.id, value: answer, confirmed: true }); }}><strong>{dialog.title}</strong>{dialog.message && <pre>{dialog.message}</pre>}{dialog.method === "select" ? <select aria-label={dialog.title} required value={answer} onChange={e => setAnswer(e.target.value)}><option value="" disabled>{t("nodeAgentSelect")}</option>{dialog.options?.map(option => <option key={option}>{option}</option>)}</select> : dialog.method !== "confirm" && <textarea aria-label={dialog.title} value={answer} onChange={e => setAnswer(e.target.value)} rows={dialog.method === "editor" ? 6 : 2} />}<button className="node-primary" disabled={dialogBusy || !connected} type="submit">{t("confirm")}</button><button disabled={dialogBusy || !connected} type="button" onClick={() => act("agent_dialog", { id: dialog.id, cancelled: true })}>{t("cancel")}</button></form>}
		<form className="node-agent-input" onSubmit={e => { e.preventDefault(); submit(); }}>
			{ready && <ComposerScene />}
			<textarea aria-label={t("nodeAgentPrompt")} placeholder={t("nodeAgentPrompt")} value={draft}
				onChange={e => setDraft(e.target.value)} rows={3} disabled={!ready}
				onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
			<div>
				<AssistantModelPicker label={t("nodeAgentModel")} current={agent?.model} models={agent?.models}
					disabled={!ready || agent.running || busy} setup={manageModels}
					select={({ provider, id }) => act("agent_model", { provider, modelId: id })} />
				<ThinkingLabel status={agent?.thinkingStatus} />
				<UsagePopover stats={agent?.stats} conversationId={agent?.id} onRefresh={refreshUsage} />
				{agent?.running && <>
					<select aria-label={t("nodeAgentQueue")} value={queue} onChange={e => setQueue(e.target.value as "steer" | "followUp")}>
						<option value="followUp">{t("nodeAgentFollowUp")}</option>
						<option value="steer">{t("nodeAgentSteer")}</option>
					</select>
					<button type="button" disabled={!connected} onClick={() => act("agent_abort")}>{t("stop")}</button>
				</>}
				<button type="submit" aria-label={t("nodeAgentSend")} title={t("nodeAgentSend")} disabled={!canSend}>
					<FiArrowUp aria-hidden="true" />
				</button>
			</div>
		</form>
	</section>;
}
