import { useEffect, useRef, useState } from "react";
import type { ClientMessage, ScmBranchEntry, ScmFileEntry, ServerMessage } from "./types";

// Keep workspace status in its own response slot, separate from file preview requests.
let statusId = 0;
const emptyFiles: ScmFileEntry[] = [];
export function useWorkspaceScm(cwd: string, ready: boolean, dirty: number, data: ServerMessage | null, send: (message: ClientMessage) => boolean) {
	const request = useRef(0);
	const [status, setStatus] = useState<{ cwd: string; files: ScmFileEntry[]; notRepo: boolean; base: string; branch: string; branches: ScmBranchEntry[] } | null>(null);
	useEffect(() => {
		if (!ready || !cwd) return;
		const refresh = () => {
			if (document.visibilityState === "hidden") return;
			request.current = ++statusId;
			send({ type: "scm_status", reqId: request.current });
		};
		refresh();
		window.addEventListener("focus", refresh);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			request.current = 0;
			window.removeEventListener("focus", refresh);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [cwd, ready, dirty, send]);
	useEffect(() => {
		if (data?.type !== "scm_data" || data.kind !== "status" || data.reqId !== request.current || data.cwd !== cwd) return;
		if (!data.ok) {
			setStatus(null);
			return;
		}
		setStatus({ cwd, files: (data.files ?? []).map((file) => ({ ...file, path: file.path.replaceAll("\\", "/") })), base: data.base ?? "", branch: data.branch ?? "", branches: data.branches ?? [], notRepo: !!data.notRepo });
	}, [data, cwd]);
	return status?.cwd === cwd ? { ...status, loaded: true } : { loaded: false, cwd, files: emptyFiles, notRepo: false, base: "", branch: "", branches: [] };
}
