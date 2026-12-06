import { useContext, useEffect, useRef, useState } from "react";
import { FiChevronRight } from "react-icons/fi";
import type { ServerMessage, UiMessage, UiSummaryFiles, UiSummaryReadRef } from "../types";
import { useChatT } from "../i18n";
import { displayReadPath } from "../read-presentation";
import { ChatTransportContext } from "../workspace-context";
import { FullChatTools } from "../chat-tool-state";
import { randomUuid } from "../uuid";
import { ToolCallBlock } from "./ToolCallBlock";

function openFile(path: string) {
	window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", { detail: { path, line: 1 } }));
}

function SummaryPath({ path, onClick }: { path: string; onClick?: () => void }) {
	return <button type="button" className="summary-files-path" title={path} onClick={onClick ?? (() => openFile(path))}>{displayReadPath(path)}</button>;
}

/** Resolve one historical Read result only when its summary row nears the viewport. */
function SummaryReadItem({ path, readRef, conversationId }: { path: string; readRef?: UiSummaryReadRef; conversationId?: string }) {
	const t = useChatT();
	const send = useContext(ChatTransportContext);
	const item = useRef<HTMLLIElement>(null);
	const [near, setNear] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [failed, setFailed] = useState(false);
	const [result, setResult] = useState<UiMessage>();
	useEffect(() => {
		const element = item.current;
		if (!element || !readRef || near || result || failed) return;
		if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
		const observer = new IntersectionObserver(([entry]) => {
			if (!entry.isIntersecting) return;
			setNear(true);
			observer.disconnect();
		}, { rootMargin: "400px" });
		observer.observe(element);
		return () => observer.disconnect();
	}, [readRef, near, result, failed]);
	useEffect(() => {
		if (!near || !readRef || !conversationId || result || failed) return;
		let active = true;
		const reqId = randomUuid();
		const receive = (event: Event) => {
			const message = (event as CustomEvent<Extract<ServerMessage, { type: "tree_content_result" }>>).detail;
			if (!active || message.type !== "tree_content_result" || message.reqId !== reqId || message.conversationId !== conversationId || message.entryId !== readRef.entryId) return;
			setResult({
				id: `t-${readRef.toolCallId}`,
				role: "toolResult",
				toolCallId: readRef.toolCallId,
				toolName: "read",
				content: [{ type: "text", text: message.content }],
				...(readRef.isError ? { isError: true } : {}),
			});
		};
		window.addEventListener("pi-tree-response", receive);
		const timer = window.setTimeout(() => { if (active) setFailed(true); }, 15000);
		if (!send({ type: "tree_content", conversationId, reqId, entryId: readRef.entryId })) setFailed(true);
		return () => { active = false; clearTimeout(timer); window.removeEventListener("pi-tree-response", receive); };
	}, [near, readRef, conversationId, result, failed, send, attempt]);
	if (result && readRef) return <li ref={item} className="summary-files-read-item">
		<FullChatTools.Provider value={true}><ToolCallBlock block={{ type: "toolCall", id: `summary-read-${readRef.entryId}`, name: "read", argumentsText: readRef.argumentsText ?? JSON.stringify({ path }) }} view={{ result, streaming: false }} wrap /></FullChatTools.Provider>
	</li>;
	return <li ref={item} className="summary-files-read-item summary-files-read-pending" aria-busy={near && !failed && !!readRef || undefined}>
		<SummaryPath path={path} onClick={failed && readRef ? () => { setFailed(false); setAttempt(value => value + 1); } : undefined} />
		{readRef && near && <small className={failed ? "summary-files-preview-error" : "summary-files-preview-loading"}>{failed ? t("treeFailed") : t("loading")}</small>}
	</li>;
}

/**
 * Compaction / branch summaries carry a `<read-files>`+`<modified-files>` tail.
 * Paths stay in the snapshot; historical Read bodies are resolved on demand.
 */
export function SummaryFilesCard({ files, conversationId }: { files: UiSummaryFiles; conversationId?: string }) {
	const t = useChatT();
	const groups = [
		{ kind: "modified", label: t("summaryFilesModified"), paths: files.modified },
		{ kind: "read", label: t("summaryFilesRead"), paths: files.read },
	].filter((group) => group.paths.length > 0);
	if (groups.length === 0) return null;
	return <div className="summary-files">
		{groups.map((group) => <details className="summary-files-group" key={group.kind}>
			<summary>
				<FiChevronRight className="summary-files-chevron" aria-hidden="true" />
				<span className="summary-files-label">{group.label}</span>
				<span className="summary-files-count">{group.paths.length}</span>
			</summary>
			<ul className="summary-files-list">
				{group.paths.map((path, index) => group.kind === "read"
					? <SummaryReadItem key={`${group.kind}:${path}:${index}`} path={path} readRef={files.readRefs?.[path]} conversationId={conversationId} />
					: <li key={`${group.kind}:${path}:${index}`}><SummaryPath path={path} /></li>)}
			</ul>
		</details>)}
	</div>;
}
