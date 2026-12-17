import { thinkingText } from "../assistant-content";
import { useContext, useEffect, useState } from "react";
import { FiChevronRight } from "react-icons/fi";
import { executionText, useT } from "../i18n";
import type { UiThinkingBlock } from "../types";
import { elapsedLabel } from "../bash-presentation";
import { durationText } from "../tool-presentation";
import { SearchReveal, useDisclosure } from "./ChatDisclosure";
import { useStreamText } from "./use-stream-text";
import { streamPrefix } from "../stream-markdown";

/** The local clock is only a live hint. Settled rows display recorded time. */
export function useLiveClock(active: boolean) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [active]);
	return now;
}

function LiveSnippet({ text, paused }: { text: string; paused?: boolean }) {
	// Keep the beginning still instead of scrolling a moving 240-character window.
	const snippet = useStreamText(streamPrefix(text.trimStart(), 240), true, paused);
	return <span className="execution-snippet">{snippet}</span>;
}

interface ThinkingProps {
	id: string;
	source: string;
	block: UiThinkingBlock;
	live?: boolean;
	paused?: boolean;
	outcome?: string;
	wrap?: boolean;
}
export function ThinkingBlock({ id, source, block, live, paused, outcome, wrap }: ThinkingProps) {
	const t = useT();
	const [start] = useState(Date.now);
	const now = useLiveClock(!!live && !paused);
	const summary = thinkingText(block);
	const [expanded, toggle] = useDisclosure(id, !!wrap, useContext(SearchReveal) === source);
	const elapsed = block.durationMs ?? (live ? Math.max(0, now - start) : undefined);
	const label = block.redacted ? executionText("thinkingRedacted") : outcome === "aborted" ? executionText("thinkingStopped") : outcome === "error" ? executionText("thinkingFailed") : "";
	return <div className="execution-thinking" data-msg-id={source} data-live={live || undefined} data-paused={paused || undefined}>
		<button type="button" className="execution-disclosure" disabled={!summary} aria-expanded={summary ? expanded : undefined} onClick={toggle}>
			<span className="execution-verb">{executionText("waitThinking")}</span>
			{label && <span className="execution-status">{label}</span>}
			{elapsed !== undefined && !block.redacted && (elapsed >= 1000 || !live) &&
				<span className="execution-time">{elapsed < 1000 ? durationText(elapsed) : elapsedLabel(elapsed / 1000)}</span>}
			{summary && <FiChevronRight className="execution-chevron" aria-hidden="true" />}
			{summary && !expanded && live && <LiveSnippet text={summary} paused={paused} />}
		</button>
		{summary && expanded && <div className="execution-reasoning">{summary}{block.truncated && <p className="trunc-note">{t("truncated")}</p>}</div>}
	</div>;
}
