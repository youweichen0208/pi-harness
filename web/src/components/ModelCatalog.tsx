import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FiActivity, FiAlertCircle, FiBox, FiCheckCircle, FiRefreshCw, FiSearch } from "react-icons/fi";
import { useT } from "../i18n";
import type { ClientMessage, ModelInfo, PiConfiguredProvider, PiModelTestStatus, ServerMessage } from "../types";
import { randomUuid } from "../uuid";

type Send = (msg: ClientMessage) => boolean;
type Catalog = Extract<ServerMessage, { type: "pi_model_catalog_result" }>;
type Request = Extract<ClientMessage, { type: "pi_test_model" }>;
type Result = Pick<Extract<ServerMessage, { type: "pi_test_model_result" }>, "status" | "elapsedMs" | "httpStatus">;

const messages = {
	ok: "modelTestOk", auth: "modelTestAuth", missing: "modelTestMissing", limited: "modelTestLimited",
	invalid: "modelTestInvalid", network: "modelTestNetwork", credentials: "modelTestCredentials",
	timeout: "modelTestTimeout", http: "modelTestHttp", response: "modelTestResponse", busy: "modelTestBusy",
} as const satisfies Record<PiModelTestStatus, string>;

export function useModelTests(conversationId: string, send: Send) {
	const [results, setResults] = useState<Map<string, Result>>(new Map());
	const [pending, setPending] = useState<{ requestId: string; row: string }>();
	const current = useRef<typeof pending>(undefined);
	function finish(result: Result) {
		const row = current.current?.row;
		if (row) setResults(prev => new Map(prev).set(row, result));
		current.current = undefined;
		setPending(undefined);
	}
	useEffect(() => {
		const receive = (event: Event) => {
			const msg = (event as CustomEvent<Extract<ServerMessage, { type: "pi_test_model_result" }>>).detail;
			if (msg.conversationId === conversationId && msg.requestId === current.current?.requestId) finish(msg);
		};
		window.addEventListener("pi_test_model_result", receive);
		return () => window.removeEventListener("pi_test_model_result", receive);
	}, [conversationId]);
	useEffect(() => {
		if (!pending) return;
		const timer = window.setTimeout(() => finish({ status: "timeout", elapsedMs: 18000 }), 18000);
		return () => window.clearTimeout(timer);
	}, [pending?.requestId]);
	function run(row: string, request: Pick<Request, "provider" | "modelId" | "connection">) {
		if (current.current) return;
		const requestId = randomUuid();
		current.current = { row, requestId };
		setPending(current.current);
		if (!send({ type: "pi_test_model", conversationId, requestId, ...request })) finish({ status: "network", elapsedMs: 0 });
	}
	// Discard stale feedback as soon as a draft's connection or row changes.
	function clear(all = false) {
		if (current.current && (all || current.current.row.startsWith("draft:"))) {
			current.current = { requestId: current.current.requestId, row: "" };
			setPending(current.current);
		}
		setResults(prev => new Map([...prev].filter(([key]) => !all && !key.startsWith("draft:"))));
	}
	return { run, pending: pending?.row, results, clear };
}

export type ModelTests = ReturnType<typeof useModelTests>;

export function TestModelButton({ tests, row, modelId, onClick, disabled }: {
	tests: ModelTests; row: string; modelId: string; onClick(): void; disabled?: boolean;
}) {
	const t = useT();
	const checking = tests.pending === row;
	return <button type="button" className="model-test-button" aria-label={t("modelTestLabel", { model: modelId })}
		title={t("modelTestHint")} disabled={disabled || tests.pending !== undefined} aria-busy={checking} onClick={onClick}>
		{checking ? <span className="thinking-spinner" aria-hidden="true" /> : <FiActivity aria-hidden="true" />}
		{t(checking ? "modelTestRunning" : "modelTest")}
	</button>;
}

export function ModelTestResult({ tests, row }: { tests: ModelTests; row: string }) {
	const t = useT();
	const feedback = useRef<HTMLDivElement>(null);
	const result = tests.results.get(row);
	useLayoutEffect(() => {
		// Keep the outcome alongside the tested row on short screens. Do
		// not move the user back if they scrolled away during the request.
		const el = feedback.current;
		const list = el?.closest(".model-catalog-list, .model-id-list");
		if (!list || !el) return;
		const bounds = list.getBoundingClientRect(), rect = el.getBoundingClientRect();
		if (rect.top > bounds.top && rect.top <= bounds.bottom + 2 && rect.bottom > bounds.bottom)
			list.scrollTop += rect.bottom - bounds.bottom + 4;
	}, [result]);
	if (!result || tests.pending === row) return null;
	const ok = result.status === "ok";
	return <div ref={feedback} className="model-test-result" data-state={result.status} role="status">
		{ok ? <FiCheckCircle aria-hidden="true" /> : <FiAlertCircle aria-hidden="true" />}
		<span>{t(messages[result.status])}{ok ? " · " + result.elapsedMs + " ms" : result.httpStatus ? " · HTTP " + result.httpStatus : ""}</span>
	</div>;
}

type Group = { provider: string; connection?: PiConfiguredProvider; configuredIds?: Set<string>; items: Map<string, string> };

export function ModelCatalog({ models, current, conversationId, send, tests, choose, selected, busy, refreshing, refresh }: {
	models: ModelInfo[]; current?: string; conversationId: string; send: Send; tests: ModelTests;
	choose(connection: PiConfiguredProvider, id: string): void; selected?: string; busy: boolean; refreshing: boolean; refresh(): void;
}) {
	const t = useT();
	const [query, setQuery] = useState("");
	const [catalog, setCatalog] = useState<Catalog>();
	useEffect(() => {
		const requestId = randomUuid();
		const receive = (e: Event) => {
			const msg = (e as CustomEvent<Catalog>).detail;
			if (msg.conversationId === conversationId && msg.requestId === requestId) setCatalog(msg);
		};
		window.addEventListener("pi_model_catalog_result", receive);
		send({ type: "pi_model_catalog", conversationId, requestId });
		return () => window.removeEventListener("pi_model_catalog_result", receive);
	}, [send, conversationId, models]);

	// Show the native picker immediately, even for account-only providers.
	// Merge in saved IDs that have not reached the active session yet.
	const groups = useMemo(() => {
		const byProvider = new Map<string, Group>();
		for (const connection of catalog?.providers ?? []) {
			byProvider.set(connection.provider, { provider: connection.provider, connection, configuredIds: new Set(connection.modelIds),
				items: new Map(connection.modelIds.map(id => [id, id])) });
		}
		for (const { provider, id: ref, name } of models) {
			const id = ref.startsWith(provider + "/") ? ref.slice(provider.length + 1) : ref;
			if (!byProvider.has(provider)) byProvider.set(provider, { provider, items: new Map() });
			byProvider.get(provider)!.items.set(id, name);
		}
		return Array.from(byProvider.values());
	}, [catalog, models]);
	const filter = query.trim().toLowerCase();
	const count = groups.reduce((n, g) => n + g.items.size, 0);
	const visible = groups.map(group => ({
		...group, items: [...group.items].filter(([id, name]) => !filter || (group.provider + "/" + id + " " + name).toLowerCase().includes(filter)),
	})).filter(g => g.items.length);

	return <aside className="model-catalog" aria-labelledby="model-catalog-title">
		<div className="model-catalog-head">
			<h3 id="model-catalog-title">{t("modelCatalog")}</h3><span>{count}</span>
			<button type="button" aria-label={t("modelRefresh")} title={t("modelRefresh")} disabled={busy} onClick={refresh}>
				{refreshing ? <span className="thinking-spinner" aria-hidden="true" /> : <FiRefreshCw aria-hidden="true" />}
			</button>
		</div>
		{!!count && <label className="model-catalog-search">
			<FiSearch aria-hidden="true" />
			<input type="search" value={query} spellCheck={false} autoComplete="off" aria-label={t("modelSearch")} placeholder={t("modelSearch")}
				onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
		</label>}
		<div className="model-catalog-list">
			{catalog?.unavailable && <p role="status">{catalog.error ? `${t("modelRecheckFailed")} · ${catalog.error}` : t("modelRecheckFailed")}</p>}
			{!visible.length && <div className="model-catalog-empty">
				{!count && <FiBox aria-hidden="true" />}
				<p>{t(count ? "modelSearchEmpty" : "modelCatalogEmpty")}</p>
			</div>}
			{visible.map(({ provider, items, connection, configuredIds }) => <section key={provider} className="model-provider-group" aria-label={provider}>
				<h4 title={provider}>{provider}</h4>
				<ul>{items.map(([id, name]) => {
					const ref = provider + "/" + id;
					const configured = configuredIds?.has(id);
					const row = "saved:" + ref;
					const label = <><bdi title={name === id ? id : name + " · " + id}>{id}</bdi>
						{ref === current && <span className="model-active-mark" title={t("modelCurrent")} role="img" aria-label={t("modelCurrent")} />}</>;
					return <li key={id} data-model={ref} data-selected={selected === ref || undefined}>
						<div className="model-catalog-row">
							{connection && configured ? <>
								<button type="button" className="model-catalog-name" title={t("modelLoad", { model: id })}
									disabled={busy} onClick={() => choose(connection, id)}>{label}</button>
								<TestModelButton tests={tests} row={row} modelId={id} disabled={busy}
									onClick={() => tests.run(row, { provider, modelId: id })} />
							</> : <div className="model-catalog-name" title={t("modelRuntimeOnly")}>{label}</div>}
						</div>
						<ModelTestResult tests={tests} row={row} />
					</li>;
				})}</ul>
			</section>)}
		</div>
	</aside>;
}
