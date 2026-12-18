import { useEffect, useMemo, useRef, useState } from "react";
import type { ClientMessage, ServerMessage, UiState } from "./types";
import type { ReviewTurn } from "./changes";
import { artifactPaths, workspaceArtifacts } from "./workspace-artifacts";

type Checked = Extract<ServerMessage, { type: "conversation_files_checked" }>;
type Send = (message: ClientMessage) => boolean;
let nextCheck = 0;

// The server checks at most 64 paths per request. Keep one batch in flight
// because the workbench stores only the last response, not a response queue.
function useExistingFiles(cwd: string | undefined, turns: ReviewTurn[], send: Send,
	checked: Checked | null, changed: { path: string } | null) {
	const [files, setFiles] = useState<string[]>([]);
	const pending = useRef<{ id: number; accept: (paths: string[]) => void }>();
	// A streamed token may change the turn array without changing its files.
	const key = useMemo(() => JSON.stringify(artifactPaths(turns)), [turns]);
	const candidates = useMemo<string[]>(() => JSON.parse(key), [key]);
	const refresh = changed && candidates.includes(changed.path) ? changed : null;
	useEffect(() => {
		if (!cwd) return;
		const existing: string[] = [];
		const check = (start: number) => {
			if (start >= candidates.length) {
				setFiles(existing);
				return;
			}
			const paths = candidates.slice(start, start + 64);
			const reqId = ++nextCheck;
			if (send({ type: "check_conversation_files", cwd, paths, reqId })) {
				pending.current = { id: reqId, accept: verified => {
					existing.push(...verified);
					check(start + paths.length);
				} };
			}
		};
		check(0);
		return () => { pending.current = undefined; };
	}, [cwd, candidates, refresh, send]);
	useEffect(() => {
		const request = pending.current;
		if (!request || !checked || checked.cwd !== cwd || checked.reqId !== request.id) return;
		pending.current = undefined;
		request.accept(checked.paths);
	}, [checked, cwd]);
	return files;
}

export function useWorkspaceArtifacts(state: UiState | null, turns: ReviewTurn[], active: boolean, send: Send,
	checked: Checked | null, changed: { path: string } | null) {
	const review = state?.plan?.review;
	const files = useExistingFiles(active ? state?.cwd : undefined, turns, send, checked, changed);
	return useMemo(() => workspaceArtifacts(files, review), [files, review]);
}
