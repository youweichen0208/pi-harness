import { FullChatTools, chatToolState, showToolOutcome, toolStateLabel } from "../chat-tool-state";
import { LuBraces, LuChevronRight } from "react-icons/lu";
import { BashSummary } from "./BashSummary";
import { bashCommand, bashDescription } from "../bash-steps";
import { browserAction } from "../browser-progress";
import { codemodeRecords } from "../codemode-records";
import { copyText } from "../clipboard";
import { ToolOutputDownload } from "./ToolOutputDownload";
import type { ReactNode } from "react";
import { useContext, useEffect, useState } from "react";
import type { UiToolCallBlock } from "../types";
import type { ToolView } from "./ToolCallBlock";
import { useChatT } from "../i18n";
import { codemodeScript } from "../codemode-presentation";
import { WorkspacePathContext } from "../workspace-context";
import { withToken } from "../auth-token";
import { getClientId } from "../use-chat";
import { Markdown } from "./Markdown";

export function CodemodeCard({ block, view, wrap = true, readOnly = false }: { block: UiToolCallBlock; view: ToolView; wrap?: boolean; readOnly?: boolean }) {
	const t = useChatT();
	const cwd = useContext(WorkspacePathContext);
	const [manualOpen, setOpen] = useState<boolean>();
	const [tab, setTab] = useState<"calls" | "script" | "output">("calls");
	const [all, setAll] = useState(false);
	const [feedback, setFeedback] = useState("");
	const [saving, setSaving] = useState(false);
	const details = view.result?.codemode ?? view.codemode;
	const done = !!view.result || !!view.status && !view.status.running || !!view.abandoned || !(view.runActive ?? view.streaming);
	const { calls, totalCalls: count } = codemodeRecords(details, view.result?.nestedCalls ?? view.nestedCalls, done);
	useEffect(() => {
		const reveal = (event: Event) => {
			if ((event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId === block.id) { setOpen(true); setTab("calls"); }
		};
		window.addEventListener("pi:reveal-tool", reveal);
		return () => window.removeEventListener("pi:reveal-tool", reveal);
	}, [block.id]);
	const full = useContext(FullChatTools);
	const visual = chatToolState(view);
	const running = full === undefined ? !done && (view.runActive ?? view.streaming) : visual === "running";
	const failed = view.result?.isError ?? view.status?.isError;
	const singleShell = done && !failed && count === 1 && calls[0]?.name === "bash" && calls[0].status === "ok";
	const open = manualOpen ?? (full === undefined ? wrap && !singleShell : full || failed || running);
	const status = full !== undefined ? toolStateLabel[visual] : failed ? "error" : done && !view.result && (!view.status || view.status.running) ? "cmUnfinished" : done ? "done" : running ? "running" : "toolQueued";
	const output = view.result?.content.map(part => part.type === "text" ? part.text : "").join("\n") ?? view.liveOutput ?? "";
	const script = codemodeScript(block.argumentsText);
	const images = view.result?.content.filter(part => part.type === "image").map(part => "dataUrl" in part && typeof part.dataUrl === "string" && /^data:image\/(png|jpeg|gif|webp);base64,/.test(part.dataUrl) ? part.dataUrl : undefined) ?? [];
	const priced = calls.filter(call => call.cost !== undefined);
	const cost = priced.reduce((sum, call) => sum + (call.cost ?? 0), 0);
	const copy = async (text: string, doc: Document) => { try { await copyText(text, doc); setFeedback(t("copied")); } catch (error) { setFeedback(String(error)); } };
	const imageAction = async (url: string, attach: boolean, index: number) => {
		setSaving(true); setFeedback("");
		try {
			if (attach) {
				const blob = await (await fetch(url)).blob();
				const attached = await new Promise<boolean>(complete => window.dispatchEvent(new CustomEvent("pi-codemode-attach", { detail: { cwd, complete, file: new File([blob], `codemode-${index}.${blob.type.split("/")[1]}`, { type: blob.type }) } })));
				if (!attached) throw new Error(t("imageLoadFailed", { name: `codemode-${index}` }));
				setFeedback(t("cmAttached"));
			} else {
				const response = await fetch(withToken("/api/codemode-image"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId: getClientId(), cwd, dataUrl: url }) });
				const result = await response.json(); if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
				setFeedback(t("cmSaved", { path: result.path }));
			}
		} catch (error) { setFeedback((error as Error).message); } finally { setSaving(false); }
	};
	return <section data-tool-state={full !== undefined ? visual : undefined} className={`codemode-card ${singleShell ? "codemode-compact" : ""} ${failed ? "err" : running ? "run" : ""}`} data-tool-call-id={block.id}>
		<button type="button" className="codemode-head" aria-expanded={open} onClick={() => setOpen(!open)}>
			<LuBraces className="toolcall-icon" aria-hidden="true" />
			<strong className={running || visual === "queued" ? "tool-live-flow" : undefined}>{block.name}</strong>
			{(full !== undefined ? showToolOutcome(visual) : failed || status === "cmUnfinished") && <span className="codemode-state">{t(status)}</span>}
			{priced.length > 0 && <small>${cost.toFixed(4)}</small>}
		</button>
		{open && <>
			<div className="codemode-tabs" role="tablist" aria-label="Codemode">{(["calls", "script", "output"] as const).map(value => <button key={value} id={`${block.id}-${value}`} role="tab" aria-selected={tab === value} aria-controls={`${block.id}-panel`} tabIndex={tab === value ? 0 : -1} onKeyDown={e => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); const tabs = ["calls", "script", "output"] as const; const next = tabs[(tabs.indexOf(value) + (e.key === "ArrowRight" ? 1 : 2)) % 3]; setTab(next); document.getElementById(`${block.id}-${next}`)?.focus(); } }} onClick={() => setTab(value)}>{t(value === "calls" ? "cmCalls" : value === "script" ? "cmScript" : "output")}{value === "calls" && ` · ${count}`}</button>)}<span />{tab === "output" && view.result?.toolOutputUrl && <div className="codemode-download"><ToolOutputDownload url={view.result.toolOutputUrl} compact /></div>}{tab !== "calls" && <button className="codemode-copy" onClick={event => void copy(tab === "script" ? script : output, event.currentTarget.ownerDocument)}>{t("copy")}</button>}</div>
			<div className="codemode-body" id={`${block.id}-panel`} role="tabpanel" aria-labelledby={`${block.id}-${tab}`}>
				{tab === "calls" && <>{calls.length > 8 && <button className="codemode-expand" onClick={() => setAll(!all)}>{t(all ? "cmCollapseCalls" : "cmMoreCalls", { n: calls.length - 8 })}</button>}{(all ? calls : calls.slice(-8)).map(call => {
					const action = browserAction(call.name, t, call.args);
					const command = call.name === "bash" ? bashCommand(call.args) : null;
					return <details className={`codemode-call ${call.status}${command ? " codemode-bash" : ""}`} key={call.key}>
						<summary>
							<span className="codemode-call-dot" aria-label={t(call.status === "ok" ? "done" : call.status === "unfinished" ? "cmUnfinished" : call.status === "cancelled" ? "cmCancelled" : call.status === "running" ? done ? "cmUnfinished" : "running" : "error")}>{call.status === "ok" ? "✓" : call.status === "error" ? "×" : call.status === "unfinished" || call.status === "cancelled" || done && call.status === "running" ? "−" : "•"}</span>
							{!command && <code title={call.name}>{action ?? call.name}</code>}
							<span className="codemode-args">{command ? <BashSummary command={command} description={bashDescription(call.args)} /> : action ? "" : call.args}</span>
							{call.cost !== undefined && <small>${call.cost.toFixed(4)}</small>}
							{command && <LuChevronRight className="codemode-bash-arrow" aria-hidden="true" />}
						</summary>
						<pre>{command ?? call.args}</pre>
						{command && <button type="button" onClick={event => void copy(command, event.currentTarget.ownerDocument)}>{t("copy")}</button>}
						{call.error && <pre className="err">{call.error}</pre>}
					</details>;
				})}{count > calls.length && <p>{t("cmLimitedCalls", { n: count - calls.length })}</p>}{!calls.length && <p className="codemode-empty">{t(running ? "cmWaitingCalls" : "cmNoCalls")}</p>}</>}
				{tab === "script" && <><Markdown text={`\`\`\`\`javascript\n${script}\n\`\`\`\``} />{block.argumentsTruncated && <p>{t("cmTruncated")}</p>}</>}
				{tab === "output" && <><pre>{output || t(running ? "cmWaitingOutput" : "cmNoOutput")}</pre>{view.result?.content.some(part => part.type === "text" && part.truncated) && <p>{t("cmTruncated")}</p>}{details?.fullOutputPath && <div className="codemode-full-output">{t("cmFullOutput")} <code>{details.fullOutputPath}</code><button onClick={event => void copy(details.fullOutputPath!, event.currentTarget.ownerDocument)}>{t("copy")}</button></div>}</>}
			</div>
			{failed && <p className="codemode-error-note">{t("cmFailureNote")}</p>}
		</>}
		{images.length > 0 && <div className="codemode-images">{images.map((url, index) => <CodemodeImage key={index} url={url}>{!readOnly && url && <figcaption><button disabled={saving} onClick={() => void imageAction(url, false, index)}>{t("cmSaveImage")}</button><button disabled={saving} onClick={() => void imageAction(url, true, index)}>{t("cmAttachImage")}</button></figcaption>}</CodemodeImage>)}</div>}
		{feedback && <p className="codemode-feedback" role="status">{feedback}</p>}
	</section>;
}

function CodemodeImage({ url, children }: { url?: string; children: ReactNode }) {
	const t = useChatT();
	const [failedUrl, setFailedUrl] = useState<string>();
	return <figure>{!url || failedUrl === url ? <p role="status">{t("cmImageUnavailable")}</p> : <><a href={url} target="_blank" rel="noreferrer"><img src={url} alt={t("toolResultImage")} loading="lazy" onError={() => setFailedUrl(url)} /></a>{children}</>}</figure>;
}
