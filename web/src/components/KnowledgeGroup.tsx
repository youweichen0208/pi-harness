import { autoOpenTool, FullChatTools, chatToolState, groupToolState, showToolOutcome, toolStateLabel } from "../chat-tool-state";
import { useContext, useEffect, useState } from "react";
import { FiChevronRight } from "react-icons/fi";
import { useChatT } from "../i18n";
import { ToolCallBlock } from "./ToolCallBlock";
import type { ComponentProps } from "react";

export function KnowledgeGroup({ items }: { items: ComponentProps<typeof ToolCallBlock>[] }) {
	const t = useChatT();
	const full = useContext(FullChatTools);
	const [manual, setOpen] = useState<boolean>();
	const ids = items.map(item => item.block.id).join("\n");
	useEffect(() => {
		const reveal = (event: Event) => {
			const id = (event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId;
			if (id && ids.split("\n").includes(id)) setOpen(true);
		};
		window.addEventListener("pi:reveal-tool", reveal);
		return () => window.removeEventListener("pi:reveal-tool", reveal);
	}, [ids]);
	const state = groupToolState(items.map(({ view }) => chatToolState(view)));
	const open = manual ?? (full || autoOpenTool(state));
	return <section className="knowledge-group" data-tool-state={state}>
		<button type="button" className="thinking-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
			<span className={`thinking-label${state === "running" || state === "queued" ? " tool-live-flow" : ""}`}>{t("knowledgeToolInvestigate")} · {items.length}</span>
			{showToolOutcome(state) && <span className="toolcall-status">{t(toolStateLabel[state])}</span>}
			<FiChevronRight aria-hidden="true" />
		</button>
		<div hidden={!open}>{items.map(item => <ToolCallBlock key={item.block.id} {...item} />)}</div>
	</section>;
}
