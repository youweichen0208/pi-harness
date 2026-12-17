import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerMessage } from "./types";
import { randomUuid } from "./uuid";

type Page = Extract<ServerMessage, { type: "omp_subagent_transcript" }>;

// OMP pages backwards using absolute positions. A refreshed tail may overlap
// loaded history, or skip it entirely if a busy agent advanced by a full page.
function mergePage(previous: Page | undefined, page: Page, earlier: boolean): Page {
	if (!previous || previous.unavailable) return page;
	if (page.unavailable) return previous;
	if (earlier) return { ...page, messages: [...page.messages, ...previous.messages] };
	if (page.before === undefined) return page;
	const overlap = previous.messages.findIndex(message => message.id === page.messages[0]?.id);
	if (overlap < 0) return page;
	return { ...page, before: previous.before, messages: [...previous.messages.slice(0, overlap), ...page.messages] };
}

// Mounted once per child, keyed by conversation, session and launch. Only the
// selected, visible tab reads from OMP. A delayed reply can't replace a newer page.
export function useSubagentTranscript(conversationId: string, id: string, enabled: boolean, running: boolean,
	send: (message: ClientMessage) => boolean) {
	const [page, setPage] = useState<Page>();
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const pending = useRef<{ requestId: string; timer: number; earlier: boolean }>();
	const clear = useCallback(() => {
		window.clearTimeout(pending.current?.timer);
		pending.current = undefined;
	}, []);
	const load = useCallback((before?: number) => {
		if (!enabled || pending.current || document.hidden) return;
		const requestId = randomUuid();
		setFailed(false);
		const fail = () => { clear(); setBusy(false); setFailed(true); };
		pending.current = { requestId, timer: window.setTimeout(fail, 15000), earlier: before !== undefined };
		setBusy(true);
		if (!send({ type: "omp_activity", action: "transcript", conversationId, id, requestId, before })) fail();
	}, [enabled, conversationId, id, send, clear]);

	useEffect(() => {
		if (!enabled) {
			setBusy(false);
			return;
		}
		const receive = (event: Event) => {
			const result = (event as CustomEvent<Page>).detail;
			const request = pending.current;
			if (!request || result.requestId !== request.requestId || result.conversationId !== conversationId || result.subagentId !== id) return;
			clear();
			setBusy(false);
			setPage(previous => mergePage(previous, result, request.earlier));
		};
		const read = () => load();
		window.addEventListener("omp_subagent_transcript", receive);
		document.addEventListener("visibilitychange", read);
		const initial = window.setTimeout(read, 0);
		return () => {
			window.clearTimeout(initial);
			clear();
			window.removeEventListener("omp_subagent_transcript", receive);
			document.removeEventListener("visibilitychange", read);
		};
	}, [enabled, conversationId, id, running, load, clear]);

	// Event previews are not the transcript. OMP can also turn them off.
	// Keep only one bounded read in flight and fetch the final page on settlement.
	useEffect(() => {
		if (!enabled || !running || failed || busy) return;
		const timer = window.setTimeout(() => load(), 3500);
		return () => window.clearTimeout(timer);
	}, [enabled, running, failed, busy, load, page]);
	return { page, busy, failed, load };
}
