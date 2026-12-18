import { useEffect, useState } from "react";
import { FiStopCircle, FiTerminal } from "react-icons/fi";
import { useT } from "../i18n";
import type { ClientMessage, PromptResult, UiState } from "../types";
import { randomUuid } from "../uuid";

type Send = (message: ClientMessage) => boolean;
type Props = {
	state: UiState;
	connected: boolean;
	promptResult: PromptResult | null;
	send: Send;
};

export function PiSessionActions({ state, connected, promptResult, send }: Props) {
	const t = useT();
	const [command, setCommand] = useState("");
	const [share, setShare] = useState(false);
	const [pending, setPending] = useState<{ id: string; command?: string }>();
	const [failed, setFailed] = useState(false);
	const id = state.conversationId, info = state.runtime;
	const locked = !!state.plan || !connected || !info?.ready || !!info.tui || !!pending || !!info.bashRunning;
	const submit = () => {
		if (locked || !state.sessionId) return;
		const requestId = randomUuid();
		const target = { cwd: state.cwd, conversationId: id, sessionId: state.sessionId };
		if (send({ type: "prompt", requestId, operation: "bash", target, text: command, excludeFromContext: !share })) {
			setPending({ id: requestId, command });
			setFailed(false);
		}
	};
	useEffect(() => {
		if (!pending || promptResult?.requestId !== pending.id || promptResult.receipt === "processing") return;
		if (promptResult.ok && promptResult.conversationId === id) {
			if (pending.command !== undefined) {
				setCommand(value => value === pending.command ? "" : value);
				setShare(false);
			}
		} else setFailed(true);
		setPending(undefined);
	}, [id, pending, promptResult]);
	useEffect(() => {
		if (!pending || !connected) return;
		// A reconnect can only ask for the receipt. Never reissue a shell command.
		const timer = window.setInterval(() => send({ type: "query_prompt_receipt", requestId: pending.id }), 2500);
		return () => window.clearInterval(timer);
	}, [pending, connected, send]);
	return <>
		<div className="activity-commands">
			{info?.bashRunning && <button disabled={!connected} onClick={() => send({ type: "pi_activity", action: "abort_bash", conversationId: id })}><FiStopCircle />{t("piAbortBash")}</button>}
		</div>
		{failed && <p role="alert">{t("piOperationFailed")}</p>}
		<details className="pi-options">
			<summary><FiTerminal />{t("piUserBash")}</summary>
			<p className="pi-note">{t("piInFolder", { path: state.cwd })}</p>
			<form onSubmit={e => { e.preventDefault(); if (!state.isStreaming && command.trim()) submit(); }}>
				<textarea aria-label={t("piCommand")} placeholder={t("piCommand")} rows={2} maxLength={16000} value={command} onChange={e => setCommand(e.target.value)} disabled={locked} />
				<label className="pi-check"><input type="checkbox" checked={share} disabled={locked} onChange={e => setShare(e.target.checked)} />{t("piBashShare")}</label>
				<button type="submit" className="btn" disabled={locked || state.isStreaming || !command.trim()}>{t("piBashRun")}</button>
			</form>
		</details>
	</>;
}
