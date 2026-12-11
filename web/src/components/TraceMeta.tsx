import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { durationText, SLOW_TRACE_MS, type summarizeTrace } from "../trace-groups";

export function TraceDuration({ ms, command, total }: { ms: number; command?: boolean; total?: boolean }) {
	const t = useT();
	const slow = ms >= SLOW_TRACE_MS;
	return <small className={`trace-meta${command ? " command-duration" : ""}${slow ? " trace-duration-slow" : ""}`} title={total ? t("traceTotalDuration") : undefined}>
		{slow && "Slow · "}{durationText(ms)}
	</small>;
}

function LiveTraceDuration({ since }: { since: number }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>;
		const tick = () => {
			const time = Date.now();
			setNow(time);
			timer = setTimeout(tick, Math.max(1000, since + SLOW_TRACE_MS - time));
		};
		tick();
		return () => clearTimeout(timer);
	}, [since]);
	const elapsed = Math.floor((now - since) / 1000) * 1000;
	return elapsed >= SLOW_TRACE_MS ? <TraceDuration ms={elapsed} /> : null;
}

export function TraceMeta({ summary, online = true, showDuration = true }: { online?: boolean; showDuration?: boolean; summary: ReturnType<typeof summarizeTrace> }) {
	const t = useT();
	return <>
		{summary.failed > 0 && <span className="process-count failed">{t("bashGroupFailed", { n: summary.failed })}</span>}
		{summary.empty > 0 && <span className="trace-badge">{t("traceEmptyCalls", { n: summary.empty })}</span>}
		{showDuration && (summary.activeSince !== undefined ? online && <LiveTraceDuration since={summary.activeSince} /> : summary.durationMs !== undefined && <TraceDuration ms={summary.durationMs} total />)}
	</>;
}
