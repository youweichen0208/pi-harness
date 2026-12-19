import type { RequestDetailResponse, RequestMonitorSnapshot } from "./types";

export type RequestMonitorFetchResult =
	| { status: "ok"; snapshot: RequestMonitorSnapshot }
	| { status: "unavailable" }
	| { status: "error"; message: string };

export function mergeRequestSnapshot(
	prev: RequestMonitorSnapshot | null,
	incoming: RequestMonitorSnapshot,
): RequestMonitorSnapshot {
	if (!prev || incoming.reset || prev.conversationId !== incoming.conversationId || prev.sessionId !== incoming.sessionId) {
		return incoming;
	}
	if (!incoming.records.length) {
		return { ...incoming, records: prev.records };
	}
	const bySeq = new Map(prev.records.map(r => [r.seq, r]));
	for (const rec of incoming.records) bySeq.set(rec.seq, rec);
	const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
	return { ...incoming, records: merged };
}

export async function fetchRequestMonitor(
	clientId: string,
	conversationId: string,
	sinceSeq?: number,
	signal?: AbortSignal,
): Promise<RequestMonitorFetchResult> {
	const params = new URLSearchParams({ clientId, conversationId });
	if (typeof sinceSeq === "number" && Number.isSafeInteger(sinceSeq) && sinceSeq > 0) {
		params.set("since", String(sinceSeq));
	}
	try {
		const res = await fetch("/api/requests?" + params.toString(), {
			method: "GET",
			credentials: "same-origin",
			signal,
			cache: "no-store",
		});
		if (res.status === 404) return { status: "unavailable" };
		if (!res.ok) return { status: "error", message: `HTTP ${res.status}` };
		const snapshot = await res.json() as RequestMonitorSnapshot;
		return { status: "ok", snapshot };
	} catch (error) {
		if (signal?.aborted) return { status: "error", message: "aborted" };
		return { status: "error", message: error instanceof Error ? error.message : String(error) };
	}
}

export async function fetchRequestDetail(
	clientId: string,
	conversationId: string,
	seq: number,
	signal?: AbortSignal,
): Promise<RequestDetailResponse | null> {
	const params = new URLSearchParams({ clientId, conversationId, seq: String(seq) });
	try {
		const res = await fetch("/api/request-detail?" + params.toString(), {
			method: "GET",
			credentials: "same-origin",
			signal,
			cache: "no-store",
		});
		if (!res.ok) return null;
		return await res.json() as RequestDetailResponse;
	} catch {
		return null;
	}
}

export function requestExportUrl(clientId: string, conversationId: string): string {
	return "/api/request-export?" + new URLSearchParams({ clientId, conversationId }).toString();
}

export async function clearRequestMonitor(clientId: string, conversationId: string): Promise<boolean> {
	try {
		const res = await fetch("/api/requests-clear", {
			method: "POST",
			credentials: "same-origin",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ clientId, conversationId }),
		});
		return res.ok;
	} catch {
		return false;
	}
}
