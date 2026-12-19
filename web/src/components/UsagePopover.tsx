import { useEffect, useRef, useState } from "react";
import { FiActivity } from "react-icons/fi";
import type { ClientMessage, UiState } from "../types";
import { useT } from "../i18n";
import { sessionCacheHitSummary, type UsageMessage } from "../usage-metrics";

type Stats = UiState["stats"];

export interface RequestAlertBadge {
	errorCount: number;
	warnCount: number;
	totalRequests: number;
}

const formatTokens = (value: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);

export function UsagePopover({ stats, messages, conversationId, tokensPerSecond, send, onRefresh, requestMonitor, onOpenRequests }: {
	stats?: Stats;
	messages?: readonly UsageMessage[];
	conversationId?: string;
	tokensPerSecond?: number | null;
	send?: (message: Extract<ClientMessage, { type: "get_cache_warming" }>) => boolean;
	onRefresh?: () => void;
	requestMonitor?: RequestAlertBadge | null;
	onOpenRequests?: () => void;
}) {
	const t = useT();
	const root = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const pinned = useRef(false);
	useEffect(() => { setOpen(false); pinned.current = false; }, [conversationId]);
	useEffect(() => {
		if (!open || !conversationId || (!send && !onRefresh)) return;
		const refresh = () => { if (document.visibilityState === "visible") { if (onRefresh) onRefresh(); else send?.({ type: "get_cache_warming", conversationId }); } };
		refresh();
		const timer = window.setInterval(refresh, 5000);
		return () => window.clearInterval(timer);
	}, [open, conversationId, send, onRefresh]);
	useEffect(() => {
		if (!open) return;
		const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) { setOpen(false); pinned.current = false; } };
		const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); pinned.current = false; } };
		document.addEventListener("pointerdown", outside, true);
		document.addEventListener("keydown", escape);
		return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape); };
	}, [open]);
	const context = stats?.contextUsage;
	const percent = context?.percent === null || context?.percent === undefined ? null : Math.floor(context.percent);
	const shownPercent = percent === null ? 0 : Math.max(0, Math.min(100, percent));
	const level = shownPercent >= 95 ? "critical" : shownPercent >= 80 ? "warn" : "normal";
	const alertLevel = requestMonitor?.errorCount ? "error" : requestMonitor?.warnCount ? "warn" : null;
	const alertLabel = alertLevel
		? `${t(requestMonitor!.errorCount === 1 ? "rmErrCountOne" : "rmErrCount", { n: requestMonitor!.errorCount })} · ${t(requestMonitor!.warnCount === 1 ? "rmWarnCountOne" : "rmWarnCount", { n: requestMonitor!.warnCount })}`
		: "";
	const label = [
		t("usageContextTitle"),
		percent === null ? "—" : percent + "%",
		level === "critical" ? t("usageCritical") : level === "warn" ? t("usageWarning") : "",
		alertLabel,
	].filter(Boolean).join(" · ");
	const cacheSummary = sessionCacheHitSummary(messages, stats?.tokens);
	const sessionRate = cacheSummary.percent;
	const warming = stats?.cacheWarming;
	const hasRate = typeof tokensPerSecond === "number" && Number.isFinite(tokensPerSecond) && tokensPerSecond > 0;
	const hasSummary = (percent !== null && percent > 0) || (sessionRate !== null && sessionRate > 0) || hasRate || !!alertLevel || (requestMonitor?.totalRequests ?? 0) > 0;
	const money = (cost: number) => `$${cost.toFixed(4)}`;
	if (!hasSummary && !warming) return null;
	return <div className="usage-control" ref={root} onPointerEnter={() => setOpen(true)} onPointerLeave={() => { if (!pinned.current) setOpen(false); }}>
		<button type="button" className={`usage-trigger ${level}`} title={label} aria-label={label} aria-expanded={open} onFocus={() => setOpen(true)} onBlur={event => { if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) { setOpen(false); pinned.current = false; } }} onPointerDown={() => { pinned.current = !pinned.current; setOpen(pinned.current); }} onClick={(event) => { if (event.detail === 0) { pinned.current = !pinned.current; setOpen(pinned.current); } }}>
			<svg className="usage-context-ring" viewBox="0 0 24 24" fill="none" strokeWidth="2.5" aria-hidden="true">
				<circle className="usage-ring-track" cx="12" cy="12" r="9" />
				{shownPercent > 0 && <circle cx="12" cy="12" r="9" pathLength="100" stroke="currentColor" strokeDasharray={`${shownPercent} 100`} transform="rotate(-90 12 12)" />}
			</svg>
			<span className="usage-percent">{percent === null ? "—" : `${percent}%`}</span>
			{alertLevel && <span className={`usage-alert-dot is-${alertLevel}`} aria-hidden="true">{alertLevel === "error" ? "!" : "·"}</span>}
		</button>
		{open && <div className="usage-popover" role="dialog" aria-label={t("usageContextTitle")}>
			<div className="usage-head usage-overview"><strong>{t("usageContextTitle")}</strong></div>
			<div className="usage-capacity">{context?.tokens === null || context?.tokens === undefined ? "—" : formatTokens(context.tokens)} / {context?.contextWindow ? formatTokens(context.contextWindow) : "—"} <span>tokens</span></div>
			<div className="usage-head usage-cache-section"><strong>{t("usageCacheTitle")}</strong><span className={sessionRate !== null && sessionRate < 50 ? "warn" : ""}>{sessionRate === null ? "—" : `${sessionRate}%${cacheSummary.semantics === "inclusive-input" ? "†" : ""}`}</span></div>
			<div className="usage-head usage-cache-section"><strong>{t("usageSessionCost")}</strong><span>{money(stats?.cost ?? 0)}</span></div>
			{hasRate && <div className="usage-head usage-cache-section"><strong>{t("piTokenRate")}</strong><span>{tokensPerSecond.toFixed(1)} tok/s</span></div>}
			{onOpenRequests && (
				<button
					type="button"
					className="usage-monitor-btn"
					onClick={() => {
						setOpen(false);
						pinned.current = false;
						onOpenRequests();
					}}
				>
					<FiActivity aria-hidden="true" />
					<span>{t("requestMonitorTitle")}</span>
					{requestMonitor && (
						<span className={`usage-monitor-pill${alertLevel ? ` is-${alertLevel}` : ""}`}>
							{alertLevel ? alertLabel : `${requestMonitor.totalRequests}`}
						</span>
					)}
				</button>
			)}
			{warming && <section className="usage-warming" aria-label={t("cacheWarmingSession")}>
				<div className="usage-head"><strong>{t("cacheWarmingLabel")}</strong><span>{t(warming.state === "refreshing" ? "cacheWarmingRefreshing" : warming.state === "scheduled" ? "cacheWarmingScheduled" : "cacheWarmingInactive")}</span></div>
				<div className="usage-head"><span>{t("usageWarmingMode")}</span><span>{t(warming.mode === "off" ? "cacheWarmingOff" : warming.mode === "idle" ? "cacheWarmingIdle" : "cacheWarmingStreaming")}</span></div>
				{warming.nextWarmAt !== undefined && <div className="usage-head"><span>{t("cacheWarmingNext")}</span><time dateTime={new Date(warming.nextWarmAt).toISOString()}>{new Date(warming.nextWarmAt).toLocaleTimeString()}</time></div>}
				{warming.reason && <p className="usage-warming-reason">{warming.reason === "waiting for first request" ? t("usageWaitingRequest") : warming.reason}</p>}
				<div className="usage-head"><span>{t("cacheWarmingCost")}</span><span>{money(warming.cost)}</span></div>
				<p className="usage-warming-note">{t("usageCostNote")}</p>
			</section>}
		</div>}
	</div>;
}
