import { createContext, useContext, useDeferredValue, useState } from "react";
import { FiChevronRight } from "react-icons/fi";
import { useChatT } from "../i18n";
import { readableThinkingSummary } from "../thinking-summary";
import { elapsedLabel } from "../bash-presentation";

// Publish a new title only when a heading, sentence or line is complete.
function stageTitle(summary: string): string | undefined {
	const parts = summary.split(/(?<=[。！？])|(?<=[.!?])\s+|\n/);
	const tail = parts.at(-1)?.trim();
	if (tail && !/[。！？.!?]$/.test(tail) && !tail.endsWith("**")) parts.pop();
	return readableThinkingSummary(parts.join("\n").replace(/\*\*/g, "")) ?? undefined;
}

export const ThinkingExpansion = createContext<Map<string, boolean> | null>(null);

interface ThinkingBlockProps {
	segmentId: string;
	summary?: string;
	streaming?: boolean;
	paused?: boolean;
	durationMs?: number;
	outcome?: "aborted" | "error";
	wrap?: boolean;
}

export function ThinkingBlock({ segmentId, summary = "", streaming, paused, durationMs, outcome, wrap }: ThinkingBlockProps) {
	const t = useChatT();
	const choices = useContext(ThinkingExpansion);
	const [manual, setOpen] = useState<boolean | undefined>(() => choices?.get(segmentId));
	const visibleSummary = useDeferredValue(summary);
	const expanded = manual ?? !!(streaming && wrap);
	if (!streaming && !summary && durationMs === undefined && !outcome) return null;
	const label = outcome ? t(outcome === "aborted" ? "thinkingStopped" : "thinkingFailed")
		: streaming ? stageTitle(visibleSummary) || t("waitThinking")
		: durationMs === undefined ? t("thinkingDone") : t("thinkingFor", { d: elapsedLabel(durationMs / 1000) });
	const status = <span className="thinking-status">
		<span data-paused={paused || undefined} className={`thinking-label${streaming ? " streaming-color live-thought-label" : ""}`}>{label}</span>
		{summary && <FiChevronRight className="thinking-chevron" aria-hidden="true" />}
	</span>;
	return <div className={`thinking thinking-stream${streaming ? " live" : ""}${expanded && summary ? " open" : ""}`}>
		<button type="button" className="thinking-toggle" disabled={!summary} aria-expanded={summary ? expanded : undefined}
			onClick={() => { choices?.set(segmentId, !expanded); setOpen(!expanded); }}>
			{status}
		</button>
		{summary && expanded && <div className="thinking-body">{visibleSummary}</div>}
	</div>;
}
