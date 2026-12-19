import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FiActivity, FiAlertCircle, FiAlertTriangle, FiDownload, FiHelpCircle, FiInfo, FiRefreshCw, FiTrash2 } from "react-icons/fi";
import { useT } from "../i18n";
import { clearRequestMonitor, fetchRequestDetail, fetchRequestMonitor, mergeRequestSnapshot, requestExportUrl } from "../request-monitor";
import type { RequestActor, RequestAlert, RequestAlertCode, RequestDetailResponse, RequestMonitorSnapshot, RequestRecord } from "../types";

type FilterKind = "all" | "parent" | "subagent" | "system" | "alerts";
type DetailTab = "overview" | "structure" | "tools" | "guide";

interface RequestMonitorPanelProps {
	active: boolean;
	clientId?: string;
	conversationId?: string;
	isStreaming?: boolean;
	messageCount?: number;
	actions?: ReactNode;
	onSummary?: (summary: { conversationId: string; errorCount: number; warnCount: number; totalRequests: number } | null) => void;
}

const fmtTokens = (value: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const fmtBytes = (value: number) => value >= 1024 * 1024 ? `${(value / (1024 * 1024)).toFixed(2)} MB` : value >= 1024 ? `${(value / 1024).toFixed(1)} KB` : `${value} B`;
const fmtPct = (rate: number | null | undefined) => rate === null || rate === undefined ? "—" : `${(rate * 100).toFixed(1)}%`;
const fmtMs = (ms: number | null | undefined) => ms === null || ms === undefined ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
const fmtMoney = (cost: number) => `$${cost.toFixed(4)}`;

function alertCopyKey(code: RequestAlertCode): { title: string; desc: string; tip: string } {
	return {
		title: `rmRule_${code}_title`,
		desc: `rmRule_${code}_desc`,
		tip: `rmRule_${code}_tip`,
	};
}

function actorLabelKey(actor: RequestActor): string {
	switch (actor) {
		case "parent-normal": return "rmActorParent";
		case "parent-plan": return "rmActorPlan";
		case "subagent": return "rmActorSubagent";
		case "cache-warm": return "rmActorCacheWarm";
		case "compaction": return "rmActorCompaction";
		case "branch-summary": return "rmActorBranchSummary";
		case "wiki": return "rmActorWiki";
		case "ssh": return "rmActorSsh";
		case "playground": return "rmActorPlayground";
		default: return "rmActorUnattributed";
	}
}

function isSystemActor(actor: RequestActor): boolean {
	return actor === "cache-warm" || actor === "compaction" || actor === "branch-summary" || actor === "unattributed";
}

function formatEvidence(evidence?: Record<string, string | number | boolean>): string {
	if (!evidence) return "";
	return Object.entries(evidence).map(([k, v]) => `${k}=${String(v)}`).join(" · ");
}

export function RequestMonitorPanel({
	active,
	clientId,
	conversationId,
	isStreaming,
	messageCount,
	actions,
	onSummary,
}: RequestMonitorPanelProps) {
	const t = useT();
	const [snapshot, setSnapshot] = useState<RequestMonitorSnapshot | null>(null);
	const [status, setStatus] = useState<"idle" | "loading" | "ready" | "unavailable" | "error">("idle");
	const [errorText, setErrorText] = useState<string>("");
	const [filter, setFilter] = useState<FilterKind>("all");
	const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
	const [detailTab, setDetailTab] = useState<DetailTab>("overview");
	const [detailData, setDetailData] = useState<RequestDetailResponse | null>(null);
	const [showGuide, setShowGuide] = useState(false);
	const [confirmClear, setConfirmClear] = useState(false);
	const snapshotRef = useRef<RequestMonitorSnapshot | null>(null);
	snapshotRef.current = snapshot;
	const listRef = useRef<HTMLDivElement>(null);

	const load = useCallback(async (incremental: boolean, signal?: AbortSignal) => {
		if (!clientId || !conversationId) {
			setSnapshot(null);
			setStatus("idle");
			onSummary?.(null);
			return;
		}
		if (!incremental) setStatus(prev => prev === "ready" ? "ready" : "loading");
		const since = incremental && snapshotRef.current?.conversationId === conversationId
			? snapshotRef.current.nextSeq
			: undefined;
		const res = await fetchRequestMonitor(clientId, conversationId, since, signal);
		if (signal?.aborted) return;
		if (res.status === "unavailable") {
			setStatus("unavailable");
			setSnapshot(null);
			onSummary?.(null);
			return;
		}
		if (res.status === "error") {
			setStatus("error");
			setErrorText(res.message);
			return;
		}
		const merged = mergeRequestSnapshot(incremental ? snapshotRef.current : null, res.snapshot);
		setSnapshot(merged);
		setStatus("ready");
		setErrorText("");
		onSummary?.({
			conversationId: merged.conversationId,
			errorCount: merged.summary.alertCounts.error,
			warnCount: merged.summary.alertCounts.warn,
			totalRequests: merged.summary.totalRequests,
		});
	}, [clientId, conversationId, onSummary]);

	// Reset selection and fetch full snapshot on conversation change
	useEffect(() => {
		setSelectedSeq(null);
		setDetailData(null);
		setConfirmClear(false);
		setSnapshot(null);
		if (!active || !clientId || !conversationId) return;
		const ac = new AbortController();
		void load(false, ac.signal);
		return () => ac.abort();
	}, [active, clientId, conversationId, load]);

	// Event-driven incremental refresh when messages settle or streaming toggles
	useEffect(() => {
		if (!active || !clientId || !conversationId) return;
		const ac = new AbortController();
		void load(true, ac.signal);
		return () => ac.abort();
	}, [active, clientId, conversationId, messageCount, isStreaming, load]);

	// Lightweight `since=seq` short poll ONLY while panel is visible and streaming
	useEffect(() => {
		if (!active || !isStreaming || !clientId || !conversationId) return;
		const timer = window.setInterval(() => {
			if (document.visibilityState === "visible") void load(true);
		}, 2000);
		return () => window.clearInterval(timer);
	}, [active, isStreaming, clientId, conversationId, load]);

	// Dismiss inline clear confirmation on Escape without closing the parent drawer
	useEffect(() => {
		if (!confirmClear) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				setConfirmClear(false);
			}
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [confirmClear]);

	// Fetch enriched detail + baseline comparison whenever selectedSeq changes
	useEffect(() => {
		if (!active || !clientId || !conversationId || selectedSeq === null) {
			setDetailData(null);
			return;
		}
		const ac = new AbortController();
		void fetchRequestDetail(clientId, conversationId, selectedSeq, ac.signal).then(res => {
			if (!ac.signal.aborted) setDetailData(res);
		});
		return () => ac.abort();
	}, [active, clientId, conversationId, selectedSeq, snapshot?.nextSeq]);

	const alertSeqMap = useMemo(() => {
		const map = new Map<number, RequestAlert[]>();
		for (const alert of snapshot?.alerts ?? []) {
			for (const seq of alert.requestSeqs) {
				const list = map.get(seq) ?? [];
				list.push(alert);
				map.set(seq, list);
			}
		}
		return map;
	}, [snapshot?.alerts]);

	const visibleRecords = useMemo(() => {
		const list = snapshot?.records ?? [];
		return list.filter(rec => {
			if (filter === "parent") return rec.actor === "parent-normal" || rec.actor === "parent-plan";
			if (filter === "subagent") return rec.actor === "subagent";
			if (filter === "system") return isSystemActor(rec.actor);
			if (filter === "alerts") return alertSeqMap.has(rec.seq);
			return true;
		});
	}, [snapshot?.records, filter, alertSeqMap]);

	const selectedRecord: RequestRecord | undefined = useMemo(() => {
		if (detailData && detailData.record.seq === selectedSeq) return detailData.record;
		return snapshot?.records.find(r => r.seq === selectedSeq);
	}, [detailData, snapshot?.records, selectedSeq]);

	const prevBaseline = detailData?.record.seq === selectedSeq ? detailData.previousRecord : undefined;

	const sortedTools = useMemo(() => {
		if (!selectedRecord?.tools?.length) return [];
		return [...selectedRecord.tools].sort((a, b) => b.schemaChars - a.schemaChars);
	}, [selectedRecord?.tools]);

	const jumpToSeq = (seq: number) => {
		setFilter("all");
		setSelectedSeq(seq);
		setDetailTab("overview");
		requestAnimationFrame(() => {
			const row = listRef.current?.querySelector<HTMLElement>(`[data-request-seq="${seq}"]`);
			row?.scrollIntoView({ block: "nearest" });
		});
	};

	const handleClear = async () => {
		if (!clientId || !conversationId) return;
		const ok = await clearRequestMonitor(clientId, conversationId);
		setConfirmClear(false);
		if (ok) {
			setSelectedSeq(null);
			setDetailData(null);
			void load(false);
		}
	};

	const summary = snapshot?.summary;
	const inclusiveMark = summary?.usageSemantics === "inclusive-input" ? "†" : "";
	const guideSep = t("rmGuideSeparator");

	const renderGuideList = () => (
		<ul>
			<li><strong>{t("rmGuideSteadyTitle")}</strong>{guideSep}{t("rmGuideSteadyBody")}</li>
			<li><strong>{t("rmGuideBustTitle")}</strong>{guideSep}{t("rmGuideBustBody")}</li>
			<li><strong>{t("rmGuideInclusiveTitle")}</strong>{guideSep}{t("rmGuideInclusiveBody")}</li>
			<li><strong>{t("rmGuideTimingTitle")}</strong>{guideSep}{t("rmGuideTimingBody")}</li>
			<li><strong>{t("rmGuideWireTitle")}</strong>{guideSep}{t("rmGuideWireBody")}</li>
			<li><strong>{t("rmGuideUnattributedTitle")}</strong>{guideSep}{t("rmGuideUnattributedBody")}</li>
			<li><strong>{t("rmGuideSecurityTitle")}</strong>{guideSep}{t("rmGuideSecurityBody")}</li>
		</ul>
	);

	return (
		<section className="rm-panel" aria-label={t("requestMonitorTitle")}>
			<header className="rm-header">
				<div className="rm-title-group">
					<FiActivity aria-hidden="true" />
					<strong>{t("requestMonitorTitle")}</strong>
					{snapshot && (
						<span className="rm-mode-pill" data-mode={snapshot.captureMode}>
							{t(snapshot.captureMode === "hybrid" ? "rmModeHybrid" : "rmModeTranscript")}
						</span>
					)}
				</div>
				<div className="rm-toolbar">
					<button
						type="button"
						className={`tool-panel-action${showGuide ? " active" : ""}`}
						title={t("rmGuideToggle")}
						aria-label={t("rmGuideToggle")}
						aria-expanded={showGuide}
						onClick={() => setShowGuide(v => !v)}
					>
						<FiHelpCircle aria-hidden="true" />
					</button>
					{clientId && conversationId && snapshot && snapshot.captureMode === "hybrid" && !isStreaming && (
						<button
							type="button"
							className={`tool-panel-action rm-clear-btn${confirmClear ? " active" : ""}`}
							title={t("rmClearTelemetry")}
							aria-label={t("rmClearTelemetry")}
							aria-expanded={confirmClear}
							onClick={() => setConfirmClear(v => !v)}
						>
							<FiTrash2 aria-hidden="true" />
						</button>
					)}
					{clientId && conversationId && snapshot && snapshot.records.length > 0 && (
						<a
							className="tool-panel-action"
							href={requestExportUrl(clientId, conversationId)}
							download
							title={t("rmExportJson")}
							aria-label={t("rmExportJson")}
						>
							<FiDownload aria-hidden="true" />
						</a>
					)}
					<button
						type="button"
						className="tool-panel-action"
						title={t("rmRefresh")}
						aria-label={t("rmRefresh")}
						onClick={() => void load(false)}
					>
						<FiRefreshCw aria-hidden="true" />
					</button>
					{actions}
				</div>
			</header>

			<div className="rm-body">
				{confirmClear && (
					<section className="rm-confirm" role="alertdialog" aria-label={t("rmClearConfirmTitle")}>
						<strong>{t("rmClearConfirmTitle")}</strong>
						<p>{t("rmClearConfirmBody")}</p>
						<div className="rm-confirm-actions">
							<button type="button" className="rm-btn-danger" onClick={() => void handleClear()}>{t("rmClearTelemetry")}</button>
							<button type="button" className="rm-btn-neutral" onClick={() => setConfirmClear(false)}>{t("rmCancel")}</button>
						</div>
					</section>
				)}
				{showGuide && (
					<section className="rm-guide" aria-label={t("rmGuideTitle")}>
						<h4>{t("rmGuideTitle")}</h4>
						{renderGuideList()}
					</section>
				)}

				{status === "unavailable" && (
					<p className="rm-empty">{t("rmUnavailable")}</p>
				)}
				{status === "error" && (
					<p className="rm-empty rm-error">{t("rmLoadError")}: {errorText}</p>
				)}
				{status === "loading" && !snapshot && (
					<p className="rm-empty">{t("rmLoading")}</p>
				)}

				{summary && (
					<>
						<div className="rm-kpi-grid" role="region" aria-label={t("rmKpiRegion")}>
							<div className="rm-kpi-card">
								<span className="rm-kpi-label">{t("rmKpiRequests")}</span>
								<strong className="rm-kpi-val">{summary.totalRequests}</strong>
								<span className="rm-kpi-sub">
									{t("rmKpiReqBreakdown", {
										p: summary.parentRequests,
										s: summary.subagentRequests,
										sys: summary.cacheWarmRequests + summary.unattributedRequests,
									})}
								</span>
							</div>
							<div className="rm-kpi-card">
								<span className="rm-kpi-label">{t("rmKpiCache")}</span>
								<strong className={`rm-kpi-val${summary.cacheBustCount > 0 ? " is-error" : ""}`}>
									{fmtPct(summary.cacheHitRate)}{inclusiveMark}
								</strong>
								<span className="rm-kpi-sub">
									{t("rmKpiCacheSub", {
										steady: fmtPct(summary.steadyCacheHitRate),
										busts: summary.cacheBustCount,
									})}
								</span>
							</div>
							<div className="rm-kpi-card">
								<span className="rm-kpi-label">{t("rmKpiTokensCost")}</span>
								<strong className="rm-kpi-val">
									{fmtTokens(summary.tokens.total)}{inclusiveMark}
								</strong>
								<span className="rm-kpi-sub" title={`${fmtMoney(summary.cost)} · CR ${fmtTokens(summary.tokens.cacheRead)} / CW ${fmtTokens(summary.tokens.cacheWrite)}`}>
									{fmtMoney(summary.cost)} · CR {fmtTokens(summary.tokens.cacheRead)} / CW {fmtTokens(summary.tokens.cacheWrite)}
								</span>
							</div>
							<div className="rm-kpi-card">
								<span className="rm-kpi-label">{t("rmKpiAlertsTools")}</span>
								<strong className="rm-kpi-val">
									{summary.alertCounts.error + summary.alertCounts.warn === 0 ? (
										<span className="rm-tone-ok">{t("rmHealthy")}</span>
									) : (
										<span className="rm-health-split">
											<span className={summary.alertCounts.error > 0 ? "rm-tone-error" : "rm-tone-muted"}>
												{t(summary.alertCounts.error === 1 ? "rmErrCountOne" : "rmErrCount", { n: summary.alertCounts.error })}
											</span>
											<span className="rm-tone-muted"> · </span>
											<span className={summary.alertCounts.warn > 0 ? "rm-tone-warn" : "rm-tone-muted"}>
												{t(summary.alertCounts.warn === 1 ? "rmWarnCountOne" : "rmWarnCount", { n: summary.alertCounts.warn })}
											</span>
										</span>
									)}
								</strong>
								<span className="rm-kpi-sub">
									{summary.avgTtftMs !== null
										? `TTFT ${fmtMs(summary.avgTtftMs)}${summary.avgTokensPerSecond ? ` · ${summary.avgTokensPerSecond} tok/s` : ""}`
										: summary.toolCallsTotal > 0
											? t("rmKpiToolErrs", { err: summary.toolErrorCount, total: summary.toolCallsTotal })
											: t("rmNoToolCalls")}
								</span>
							</div>
						</div>

						{summary.usageSemantics === "inclusive-input" && (
							<p className="rm-note">
								† {t("rmInclusiveNote", {
									norm: Math.round(summary.cacheHitRate * 100),
									raw: Math.round(summary.rawCacheHitRate * 100),
								})}
							</p>
						)}

						{snapshot.planChain?.map((stage, i) => (
							<p key={stage.conversationId} className="rm-note" data-plan-stage={i + 1}>
								{t("rmPlanStage", {
									n: i + 1,
									requests: stage.summary.totalRequests,
									tokens: fmtTokens(stage.summary.tokens.total),
									cost: fmtMoney(stage.summary.cost),
									hit: fmtPct(stage.summary.cacheHitRate),
									alerts: stage.alertCount,
								})}
							</p>
						))}

						{snapshot.alerts.length > 0 && (
							<section className="rm-alerts" aria-label={t("rmAlertsHeading")}>
								<h4 className="rm-section-title">{t("rmAlertsHeading")} ({snapshot.alerts.length})</h4>
								{snapshot.alerts.map(alert => {
									const keys = alertCopyKey(alert.code);
									const Icon = alert.severity === "error" ? FiAlertCircle : alert.severity === "warn" ? FiAlertTriangle : FiInfo;
									const evidence = formatEvidence(alert.evidence);
									return (
										<article key={alert.code} className={`rm-alert rm-sev-${alert.severity}`} data-alert-code={alert.code}>
											<div className="rm-alert-head">
												<Icon aria-hidden="true" />
												<strong>{t(keys.title as never)}</strong>
												<code className="rm-alert-code">{alert.code}</code>
												<span className="rm-alert-count">×{alert.count}</span>
											</div>
											<p className="rm-alert-desc">{t(keys.desc as never)}</p>
											<p className="rm-alert-tip">{t(keys.tip as never)}</p>
											{evidence && <div className="rm-alert-evidence">{evidence}</div>}
											<div className="rm-alert-seqs">
												{alert.requestSeqs.slice(0, 10).map(seq => (
													<button
														key={seq}
														type="button"
														className="rm-seq-pill"
														onClick={() => jumpToSeq(seq)}
													>
														#{seq}
													</button>
												))}
											</div>
										</article>
									);
								})}
							</section>
						)}

						<div className="rm-filters" role="tablist" aria-label={t("rmFilterLabel")}>
							{(["all", "parent", "subagent", "system", "alerts"] as FilterKind[]).map(kind => (
								<button
									key={kind}
									type="button"
									role="tab"
									aria-selected={filter === kind}
									className={`rm-filter-btn${filter === kind ? " active" : ""}`}
									onClick={() => setFilter(kind)}
								>
									{t(`rmFilter_${kind}` as never)}
								</button>
							))}
						</div>

						{visibleRecords.length === 0 ? (
							<p className="rm-empty">{t("rmNoRecords")}</p>
						) : (
							<div className="rm-list" ref={listRef}>
								{visibleRecords.map(rec => {
									const rowAlerts = alertSeqMap.get(rec.seq) ?? [];
									const hasError = rowAlerts.some(a => a.severity === "error");
									const hasWarn = !hasError && rowAlerts.some(a => a.severity === "warn");
									const hitPct = rec.turnCacheHitRate !== null && rec.turnCacheHitRate !== undefined
										? Math.round(rec.turnCacheHitRate * 100)
										: null;
									const isSelected = selectedSeq === rec.seq;
									const lastAtt = rec.attempts.at(-1);
									return (
										<button
											key={rec.seq}
											type="button"
											data-request-seq={rec.seq}
											className={`rm-row${isSelected ? " selected" : ""}${hasError ? " has-error" : hasWarn ? " has-warn" : ""}`}
											onClick={() => setSelectedSeq(isSelected ? null : rec.seq)}
										>
											<span className="rm-row-seq">#{rec.seq}</span>
											<span className={`rm-actor-badge rm-actor-${rec.actor}`}>
												{t(actorLabelKey(rec.actor) as never)}
											</span>
											<span className="rm-row-model" title={rec.responseModel ? `${rec.model ?? "—"} → ${rec.responseModel}` : rec.model ?? ""}>
												{rec.model ?? "—"}{rec.thinkingLevel && rec.thinkingLevel !== "off" ? ` · ${rec.thinkingLevel}` : ""}
											</span>
											<span className="rm-row-tokens" title={`in=${rec.usage.input} cr=${rec.usage.cacheRead} cw=${rec.usage.cacheWrite} out=${rec.usage.output}`}>
												{fmtTokens(rec.usage.promptTokens)} / {fmtTokens(rec.usage.output)}
											</span>
											<span className="rm-row-cache">
												{hitPct === null ? "—" : `${hitPct}%`}
											</span>
											<span className="rm-row-timing">
												{rec.ttftMs !== undefined
													? fmtMs(rec.ttftMs)
													: lastAtt?.outcome === "in_flight"
														? "…"
														: rec.stopReason ?? "—"}
											</span>
											{rowAlerts.length > 0 && (
												<span className={`rm-row-dot ${hasError ? "is-error" : hasWarn ? "is-warn" : "is-info"}`} title={rowAlerts.map(a => a.code).join(", ")} />
											)}
										</button>
									);
								})}
							</div>
						)}

						{selectedRecord && (
							<section className="rm-detail" aria-label={t("rmDetailTitle", { seq: selectedRecord.seq })}>
								<header className="rm-detail-head">
									<strong>#{selectedRecord.seq} · {t(actorLabelKey(selectedRecord.actor) as never)}</strong>
									<span>{selectedRecord.provider ? `${selectedRecord.provider}/` : ""}{selectedRecord.model ?? "—"}{selectedRecord.responseModel ? ` → ${selectedRecord.responseModel}` : ""}</span>
								</header>

								<div className="rm-detail-tabs" role="tablist">
									{(["overview", "structure", "tools", "guide"] as DetailTab[]).map(tab => (
										<button
											key={tab}
											type="button"
											role="tab"
											aria-selected={detailTab === tab}
											data-detail-tab={tab}
											className={`rm-detail-tab${detailTab === tab ? " active" : ""}`}
											onClick={() => setDetailTab(tab)}
										>
											{t(tab === "overview" ? "rmTabOverview" : tab === "structure" ? "rmTabStructure" : tab === "tools" ? "rmTabTools" : "rmTabGuide")}
										</button>
									))}
								</div>

								{detailTab === "overview" && (
									<div className="rm-detail-pane">
										{selectedRecord.wireMode === "thread-candidate" && (
											<p className="rm-note">{t("rmDetailWireThreadNote")}</p>
										)}
										{selectedRecord.source === "hook" && (
											<div className="rm-diff-pills">
												{selectedRecord.prefixReset && <span className="rm-pill">{t("rmDiffPrefixReset")}</span>}
												{selectedRecord.prefixMutated && !selectedRecord.prefixReset && <span className="rm-pill is-error">{t("rmDiffPrefixMutated")}</span>}
												{selectedRecord.systemChanged && !selectedRecord.prefixReset && <span className="rm-pill is-warn">{t("rmDiffSystemChanged")}</span>}
												{selectedRecord.toolsChanged && !selectedRecord.prefixReset && <span className="rm-pill is-warn">{t("rmDiffToolsChanged")}</span>}
												{!selectedRecord.prefixMutated && !selectedRecord.systemChanged && !selectedRecord.toolsChanged && !selectedRecord.prefixReset && (
													<span className="rm-pill is-ok">{t("rmDiffUnchanged")}</span>
												)}
											</div>
										)}
										<dl className="rm-detail-grid">
											<dt>{t("rmDetailSource")}</dt>
											<dd>{selectedRecord.source}{selectedRecord.wireMode ? ` (${selectedRecord.wireMode})` : ""}{selectedRecord.ttlMs ? ` · TTL ${Math.round(selectedRecord.ttlMs / 1000)}s` : ""}</dd>
											<dt>{t("rmDetailStop")}</dt>
											<dd>{selectedRecord.stopReason ?? "in_flight"} · {fmtMoney(selectedRecord.cost ?? 0)}</dd>
											{(selectedRecord.headersMs !== undefined || selectedRecord.ttftMs !== undefined || selectedRecord.durationMs !== undefined) && (
												<>
													<dt>{t("rmDetailTiming")}</dt>
													<dd>
														hdr={fmtMs(selectedRecord.headersMs)} · ttft={fmtMs(selectedRecord.ttftMs)} · total={fmtMs(selectedRecord.durationMs)}
														{selectedRecord.tokensPerSecond ? ` · ${selectedRecord.tokensPerSecond} tok/s` : ""}
													</dd>
												</>
											)}
											<dt>{t("rmDetailUsage")}</dt>
											<dd>
												in={selectedRecord.usage.input.toLocaleString()}, cr={selectedRecord.usage.cacheRead.toLocaleString()}, cw={selectedRecord.usage.cacheWrite.toLocaleString()}, out={selectedRecord.usage.output.toLocaleString()} ({fmtPct(selectedRecord.turnCacheHitRate)})
											</dd>
											{selectedRecord.rawUsage && summary.usageSemantics === "inclusive-input" && (
												<>
													<dt>{t("rmDetailRawUsage")}</dt>
													<dd>rawIn={selectedRecord.rawUsage.input.toLocaleString()}, cr={selectedRecord.rawUsage.cacheRead.toLocaleString()}, cw={selectedRecord.rawUsage.cacheWrite.toLocaleString()}</dd>
												</>
											)}
											{(selectedRecord.systemHash || selectedRecord.toolsHash || selectedRecord.prefixHash) && (
												<>
													<dt>{t("rmDetailHashes")}</dt>
													<dd>
														sys={selectedRecord.systemHash?.slice(0, 8) ?? "—"} · tools={selectedRecord.toolsHash?.slice(0, 8) ?? "—"} · pfx={selectedRecord.prefixHash?.slice(0, 8) ?? "—"}
														{prevBaseline ? ` (vs #${prevBaseline.seq})` : ""}
													</dd>
												</>
											)}
											{(selectedRecord.toolsAdded?.length || selectedRecord.toolsRemoved?.length) && (
												<>
													<dt>{t("rmDiffToolsChanged")}</dt>
													<dd>
														{selectedRecord.toolsAdded?.length ? `+${selectedRecord.toolsAdded.join(", +")}` : ""}
														{selectedRecord.toolsAdded?.length && selectedRecord.toolsRemoved?.length ? " · " : ""}
														{selectedRecord.toolsRemoved?.length ? `-${selectedRecord.toolsRemoved.join(", -")}` : ""}
													</dd>
												</>
											)}
											{selectedRecord.agentName && (
												<>
													<dt>{t("rmDetailAgent")}</dt>
													<dd>{selectedRecord.agentName} ({selectedRecord.agentId?.slice(0, 8)}){selectedRecord.role ? ` · ${selectedRecord.role}` : ""}{selectedRecord.worktree ? " · worktree" : ""}</dd>
												</>
											)}
											{selectedRecord.errorMessage && (
												<>
													<dt>{t("rmDetailError")}</dt><dd className="rm-error">{selectedRecord.errorMessage}</dd>
												</>
											)}
										</dl>

										{selectedRecord.attempts.length > 0 && (
											<div className="rm-detail-block">
												<h5>{t("rmDetailAttempts")} ({selectedRecord.attempts.length})</h5>
												<ul className="rm-attempts">
													{selectedRecord.attempts.map(att => (
														<li key={att.attempt} className={att.outcome === "http_error" || att.outcome === "stream_error" || att.outcome === "orphaned" ? "rm-error" : undefined}>
															<code>#{att.attempt}</code> {att.httpStatus ? `HTTP ${att.httpStatus}` : att.outcome}
															{att.headersMs !== undefined ? ` · hdr ${fmtMs(att.headersMs)}` : ""}
															{att.ttftMs !== undefined ? ` · ttft ${fmtMs(att.ttftMs)}` : ""}
															{att.outcome ? ` · ${att.outcome}` : ""}
															{att.errorMessage ? ` (${att.errorMessage})` : ""}
															{att.safeResponseHeaders && Object.keys(att.safeResponseHeaders).length > 0 && (
																<div className="rm-safe-headers">
																	{Object.entries(att.safeResponseHeaders).map(([k, v]) => `${k}: ${v}`).join(" · ")}
																</div>
															)}
														</li>
													))}
												</ul>
											</div>
										)}

										{selectedRecord.toolCalls && selectedRecord.toolCalls.length > 0 && (
											<div className="rm-detail-block">
												<h5>{t("rmDetailTools")} ({selectedRecord.toolCalls.length})</h5>
												<ul>
													{selectedRecord.toolCalls.map(tc => (
														<li key={tc.id} className={tc.isError ? "rm-error" : undefined}>
															<code>{tc.name}</code>
															{tc.durationMs !== undefined ? ` (${fmtMs(tc.durationMs)})` : ""}{" "}
															{tc.isError ? `✗ ${tc.errorPreview ?? "error"}` : "✓"}
														</li>
													))}
												</ul>
											</div>
										)}

										{selectedRecord.diagnostics && selectedRecord.diagnostics.length > 0 && (
											<div className="rm-detail-block">
												<h5>{t("rmDetailDiagnostics")}</h5>
												<ul>
													{selectedRecord.diagnostics.map((d, i) => (
														<li key={i}><code>{d.type}</code>: {d.message}</li>
													))}
												</ul>
											</div>
										)}
									</div>
								)}

								{detailTab === "structure" && (
									<div className="rm-detail-pane">
										{selectedRecord.source !== "hook" ? (
											<p className="rm-empty">{t("rmDetailNoHookData")}</p>
										) : (
											<>
												<dl className="rm-detail-grid">
													<dt>{t("rmDetailLogicalStats")}</dt>
													<dd>
														{fmtBytes(selectedRecord.logicalRequestBytes ?? 0)} · msgs={selectedRecord.logicalMessageCount ?? 0} · sys={fmtBytes(selectedRecord.systemPromptChars ?? 0)}
														{selectedRecord.imageCount ? ` · imgs=${selectedRecord.imageCount}` : ""}
														{selectedRecord.structureKnown === false ? " · structure=unknown" : ""}
													</dd>
												</dl>

												<div className="rm-detail-block">
													<h5>{t("rmDetailBreakpoints")} ({selectedRecord.cacheBreakpoints?.length ?? 0})</h5>
													{selectedRecord.cacheBreakpoints?.length ? (
														<ul>
															{selectedRecord.cacheBreakpoints.map((bp, i) => (
																<li key={i}>
																	<code>{bp.target}{bp.messageIndex !== undefined ? `[#${bp.messageIndex}]` : ""}</code> · {bp.blockType}{bp.ttl ? ` · ttl=${bp.ttl}` : ""}
																</li>
															))}
														</ul>
													) : <p className="rm-note">{t("rmDetailNoBreakpoints")}</p>}
												</div>

												{selectedRecord.syntheticMessages && selectedRecord.syntheticMessages.length > 0 && (
													<div className="rm-detail-block">
														<h5>{t("rmDetailSynthetics")} ({selectedRecord.syntheticMessages.length})</h5>
														<ul>
															{selectedRecord.syntheticMessages.map((syn, i) => (
																<li key={i} className={syn.isTail ? "rm-error" : undefined}>
																	<code>{syn.customType}</code> @ msg #{syn.index} · {syn.chars} chars{syn.isTail ? " (TAIL)" : ""}
																</li>
															))}
														</ul>
													</div>
												)}

												{selectedRecord.messageSkeleton && selectedRecord.messageSkeleton.length > 0 && (
													<div className="rm-detail-block">
														<h5>
															{t("rmDetailSkeleton")} ({selectedRecord.logicalMessageCount ?? selectedRecord.messageSkeleton.length}
															{selectedRecord.skeletonTruncated ? `, +${selectedRecord.skeletonTruncated} omitted` : ""})
														</h5>
														<div className="rm-skeleton-list">
															{selectedRecord.messageSkeleton.map(row => (
																<div key={`${row.index}-${row.hash8}`} className="rm-skeleton-row">
																	<span>#{row.index}</span>
																	<code>{row.role}</code>
																	<span>{fmtBytes(row.chars)} · {row.blocksCount}b</span>
																	<code className="rm-hash">{row.hash8}</code>
																	{row.cacheControl && <span className="rm-pill is-ok">cache</span>}
																	{row.syntheticType && <span className="rm-pill is-warn">{row.syntheticType}</span>}
																</div>
															))}
														</div>
													</div>
												)}

												{selectedRecord.systemPreview && (
													<details className="rm-system-preview">
														<summary>{t("rmDetailSystemPreview")}</summary>
														<pre>{selectedRecord.systemPreview}</pre>
													</details>
												)}
											</>
										)}
									</div>
								)}

								{detailTab === "tools" && (
									<div className="rm-detail-pane">
										{selectedRecord.source !== "hook" ? (
											<p className="rm-empty">{t("rmDetailNoHookData")}</p>
										) : sortedTools.length === 0 ? (
											<p className="rm-empty">{t("rmDetailNoTools")}</p>
										) : (
											<>
												<p className="rm-note">
													{sortedTools.length} tools · {fmtBytes(selectedRecord.logicalToolSchemaChars ?? 0)} logical schema
												</p>
												<div className="rm-tools-list">
													{sortedTools.map(tool => {
														const isAdded = selectedRecord.toolsAdded?.includes(tool.name);
														return (
															<div key={tool.name} className="rm-tool-row">
																<code>{tool.name}</code>
																<span className="rm-tool-src">{tool.source ?? "builtin"}</span>
																<span className="rm-tool-size">{fmtBytes(tool.schemaChars)}</span>
																{isAdded && <span className="rm-pill is-warn">+new</span>}
															</div>
														);
													})}
												</div>
											</>
										)}
									</div>
								)}

								{detailTab === "guide" && (
									<div className="rm-detail-pane rm-guide-inline">
										{renderGuideList()}
									</div>
								)}
							</section>
						)}
					</>
				)}
			</div>
		</section>
	);
}
