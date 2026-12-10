import { createContext, useContext, useState } from "react";
import { useChatT } from "../i18n";

export const ThinkingExpansion = createContext<Map<string, boolean> | null>(null);

interface ThinkingBlockProps {
	segmentId: string;
	summary?: string;
	streaming?: boolean;
	paused?: boolean;
	outcome?: "aborted" | "error";
	wrap?: boolean;
}

export function ThinkingBlock({ segmentId, summary = "", streaming, paused, outcome, wrap }: ThinkingBlockProps) {
	const t = useChatT();
	const choices = useContext(ThinkingExpansion);
	const [manual, setOpen] = useState<boolean | undefined>(() => choices?.get(segmentId));
	const waiting = streaming && !summary;
	const expanded = manual ?? !!(streaming && wrap);
	const label = outcome ? t(outcome === "aborted" ? "thinkingStopped" : "thinkingFailed")
		: t("waitThinking");
	const status = <span className="thinking-status">
		<span data-paused={paused || undefined} className={`thinking-label${waiting ? " streaming-color live-thought-label" : ""}`}>{label}</span>
	</span>;
	return <div className={`thinking thinking-stream${streaming ? " live" : ""}${expanded && summary ? " open" : ""}`}>
		<button type="button" className="thinking-toggle" disabled={!summary} aria-expanded={summary ? expanded : undefined}
			onClick={() => { choices?.set(segmentId, !expanded); setOpen(!expanded); }}>
			{status}
		</button>
		{summary && (streaming || expanded) && <div className={expanded ? "thinking-body" : "thinking-preview"}><span>{summary}</span></div>}
	</div>;
}
