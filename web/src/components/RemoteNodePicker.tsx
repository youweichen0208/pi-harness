import { useEffect, useRef, useState } from "react";
import { FiRefreshCw } from "react-icons/fi";
import { useT } from "../i18n";
import { withToken } from "../auth-token";
import { getClientId } from "../use-chat";
import type { RemoteNodeRequest, RemoteNodeState } from "../types";

export function RemoteNodePicker({ cwd, conversationId, sessionId, ready, revision }: { cwd: string; conversationId: string; sessionId: string; ready: boolean; revision?: number }) {
	const t = useT();
	const [state, setState] = useState<RemoteNodeState>();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const sequence = useRef(0);
	async function request(action: RemoteNodeRequest["action"], nodeId?: string) {
		const current = ++sequence.current;
		setBusy(true); setError("");
		try {
			const body: RemoteNodeRequest = { clientId: getClientId(), cwd, conversationId, sessionId, action, nodeId };
			const response = await fetch(withToken("/api/remote-node"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error);
			if (current === sequence.current) setState(result);
		} catch (e) { if (current === sequence.current) setError((e as Error).message); }
		finally { if (current === sequence.current) setBusy(false); }
	}
	useEffect(() => {
		setState(undefined);
		if (ready) void request("state");
		return () => { sequence.current++; };
	}, [cwd, conversationId, sessionId, ready, revision]);
	return <div className="remote-node-picker">
		<label><span>{t("remoteNodeAssociate")}</span><select value={state?.nodeId ?? ""} disabled={busy || !state} onChange={event => void request("associate", event.target.value)}>
			<option value="">{t("remoteNodeNone")}</option>
			{state?.nodes.map(node => <option key={node.id} value={node.id}>{node.name} · {node.host}</option>)}
		</select></label>
		<button className="icon-button" type="button" title={t("refresh")} aria-label={t("refresh")} disabled={busy || !ready} onClick={() => void request("state")}><FiRefreshCw /></button>
		<span className="remote-node-hint">{t("remoteNodeHint")}</span>
		{error && <span role="alert">{error}</span>}
	</div>;
}
