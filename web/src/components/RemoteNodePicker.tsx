import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FiPlus, FiUpload, FiServer, FiSearch, FiTerminal, FiRefreshCw, FiLink, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import { withToken } from "../auth-token";
import { getClientId } from "../use-chat";
import { useDialogFocus } from "../use-dialog-focus";
import { Dropdown, DropdownItem } from "./Dropdown";
import type { RemoteNodeRequest, RemoteNodeState } from "../types";

export function RemoteNodePicker({ cwd, conversationId, sessionId, ready, revision, onUpload, onOpenWorkbench, children }: {
	cwd: string; conversationId: string; sessionId: string; ready: boolean; revision?: number;
	onUpload: () => void; onOpenWorkbench: () => void; children?: ReactNode;
}) {
	const t = useT();
	const [state, setState] = useState<RemoteNodeState>();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [menu, setMenu] = useState(false);
	const [nodeMenu, setNodeMenu] = useState(false);
	const [open, setOpen] = useState(false);
	const [selected, setSelected] = useState("");
	const [query, setQuery] = useState("");
	const dialogRef = useDialogFocus(open);
	const sequence = useRef(0);
	async function request(action: RemoteNodeRequest["action"], nodeId?: string) {
		const current = ++sequence.current;
		setBusy(true); setError("");
		try {
			const body: RemoteNodeRequest = { clientId: getClientId(), cwd, conversationId, sessionId, action, nodeId };
			const response = await fetch(withToken("/api/remote-node"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
			const result: RemoteNodeState & { error?: string } = await response.json();
			if (!response.ok) throw new Error(result.error || response.statusText);
			if (current !== sequence.current) return;
			setState(result);
			if (action === "associate") setOpen(false);
			else setSelected(previous => result.nodes.some(node => node.id === previous) ? previous : result.nodeId ?? "");
		} catch (e) { if (current === sequence.current) { setError((e as Error).message); } }
		finally { if (current === sequence.current) setBusy(false); }
	}
	useEffect(() => {
		setState(undefined); setSelected(""); setOpen(false); setMenu(false); setNodeMenu(false);
		if (ready) void request("state");
		return () => { sequence.current++; };
	}, [cwd, conversationId, sessionId, ready, revision]);
	const show = () => { setQuery(""); setMenu(false); setNodeMenu(false); setSelected(state?.nodeId ?? ""); setOpen(true); if (ready) void request("state"); };
	const matches = state?.nodes.filter(item => `${item.name} ${item.host}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [];
	const node = state?.nodes.find(item => item.id === state.nodeId);
	return <>
		<div className="composer-tools-menu">
			<Dropdown direction="up" align="left" keyboardNavigation open={menu} onOpenChange={setMenu} triggerClassName="composer-tools-trigger" triggerTitle={t("composerTools")} trigger={<FiPlus aria-label={t("composerTools")} />}>
				<DropdownItem disabled={!ready} onClick={() => { setMenu(false); onUpload(); }}><FiUpload aria-hidden="true" />{t("remoteUploadFile")}</DropdownItem>
				<DropdownItem onClick={show}><FiTerminal aria-hidden="true" />{t("remoteNodeAssociate")}…</DropdownItem>
			</Dropdown>
		</div>
		{children}
		{state?.nodeId && <div className="composer-node-control">
			<Dropdown direction="up" align="left" keyboardNavigation open={nodeMenu} onOpenChange={setNodeMenu} triggerClassName="composer-node-chip" triggerTitle={node ? `${node.name} (${node.host})` : state.nodeId} trigger={<><FiTerminal aria-hidden="true" /><span>SSH · {node?.name ?? state.nodeId}</span></>}>
				<DropdownItem onClick={show}><FiRefreshCw aria-hidden="true" />{t("remoteNodeSwitch")}…</DropdownItem>
				<DropdownItem disabled={busy || !ready} onClick={() => { setNodeMenu(false); setOpen(true); void request("associate", ""); }}><FiLink aria-hidden="true" />{t("remoteNodeRemove")}</DropdownItem>
			</Dropdown>
		</div>}
		{open && createPortal(<div className="modal-backdrop" onClick={() => { if (!busy) setOpen(false); }}>
			<section className="modal remote-node-modal" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="remote-node-title" onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); if (!busy) setOpen(false); } }}>
				<header><h2 id="remote-node-title"><FiTerminal aria-hidden="true" />{t("remoteNodeAssociate")}</h2><button className="icon-btn" aria-label={t("close")} disabled={busy} onClick={() => setOpen(false)}><FiX /></button></header>
				<p className="remote-node-description">{t("remoteNodeDescription")}</p>
				<fieldset className="remote-node-field" disabled={busy || !ready}>
					<legend>{t("remoteNodeSelect")}</legend>
					<div className="remote-node-select-row"><div className="remote-node-search"><FiSearch aria-hidden="true" /><input type="search" aria-label={t("remoteNodeSearch")} placeholder={t("remoteNodeSearch")} value={query} onChange={event => setQuery(event.target.value)} /></div><button className="icon-btn remote-node-refresh" title={t("refresh")} aria-label={t("refresh")} disabled={busy || !ready} onClick={() => void request("state")}><FiRefreshCw aria-hidden="true" /></button></div>
					<div className="remote-node-options">
						{matches.map(item => <label key={item.id} className={`remote-node-option${selected === item.id ? " selected" : ""}`}>
							<FiServer aria-hidden="true" /><span className="remote-node-option-copy"><strong>{item.name}</strong><span>{item.host}</span></span><input type="radio" name="remote-node" value={item.id} checked={selected === item.id} onChange={() => setSelected(item.id)} />
						</label>)}
					</div>
					{!!state?.nodes.length && !matches.length && <p role="status">{t("remoteNodeNoMatch")}</p>}
				</fieldset>
				{busy && <p role="status">{t("loading")}</p>}
				{!ready && <p role="status">{t("remoteNodeOffline")}</p>}
				{state && !state.nodes.length && <p>{t("remoteNodeEmpty")}</p>}
				{error && <p className="remote-node-error" role="alert">{error}</p>}
				<div className="remote-node-guidance"><p>{t("remoteNodeHint")}</p><button className="remote-node-workbench-link" disabled={busy} onClick={() => { setOpen(false); onOpenWorkbench(); }}>{t("remoteNodeWorkbench")}</button></div>
				<footer><button className="btn" disabled={busy} onClick={() => setOpen(false)}>{t("cancel")}</button><button className="btn primary" aria-label={t("remoteNodeAssociate")} disabled={busy || !ready || !selected || !state?.nodes.some(item => item.id === selected)} onClick={() => void request("associate", selected)}>{t("remoteNodeConfirm")}</button></footer>
			</section>
		</div>, document.body)}
	</>;
}
