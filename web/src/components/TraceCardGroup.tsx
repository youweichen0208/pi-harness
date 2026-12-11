import { useContext, useEffect, useState, type ReactNode } from "react";
import { autoOpenTool, chatToolState, FullChatTools } from "../chat-tool-state";
import { useT } from "../i18n";
import { summarizeTrace, type cardStage } from "../trace-groups";
import type { ToolView } from "./ToolCallBlock";
import { TraceMeta } from "./TraceMeta";

export function TraceCardGroup({ stage, items, children }: {
	stage: NonNullable<ReturnType<typeof cardStage>>;
	items: { id: string; view: ToolView }[];
	children: ReactNode;
}) {
	const t = useT();
	const full = useContext(FullChatTools);
	const [manual, setOpen] = useState<boolean>();
	const summary = summarizeTrace(items.map(item => item.view));
	const open = manual ?? (full || summary.empty > 0 || items.some(item => autoOpenTool(chatToolState(item.view))));
	useEffect(() => {
		const reveal = (event: Event) => {
			if (items.some(item => item.id === (event as CustomEvent).detail?.toolCallId)) setOpen(true);
		};
		window.addEventListener("pi:reveal-tool", reveal);
		return () => window.removeEventListener("pi:reveal-tool", reveal);
	}, [items]);
	return <section className="trace-card-group">
		<button type="button" className="read-group-head" aria-expanded={open} onClick={() => setOpen(!open)}>
			<span aria-hidden="true">{open ? "⌄" : "›"}</span><small className="trace-meta">{t(stage)}</small>
			<strong>{t("traceCalls", { n: summary.count })}</strong><TraceMeta summary={summary} />
		</button>
		<div hidden={!open}>{children}</div>
	</section>;
}
