import { useEffect, useState } from "react";
import { FiChevronRight } from "react-icons/fi";
import { useChatT } from "../i18n";
import { ToolCallBlock } from "./ToolCallBlock";
import type { ComponentProps } from "react";

export function KnowledgeGroup({ items }: { items: ComponentProps<typeof ToolCallBlock>[] }) {
	const t = useChatT();
	const [open, setOpen] = useState(false);
	const ids = items.map(item => item.block.id).join("\n");
	useEffect(() => {
		const reveal = (event: Event) => {
			const id = (event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId;
			if (id && ids.split("\n").includes(id)) setOpen(true);
		};
		window.addEventListener("pi:reveal-tool", reveal);
		return () => window.removeEventListener("pi:reveal-tool", reveal);
	}, [ids]);
	const failed = items.some(({ view }) => view.result?.isError || view.status?.isError);
	const running = items.some(({ view }) => view.streaming && !view.result && !view.status && !view.abandoned);
	return <section className="knowledge-group">
		<button type="button" className="thinking-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
			<span className="thinking-label">{t("knowledgeToolInvestigate")} · {items.length}</span>
			<span className="toolcall-status">{t(failed ? "error" : running ? "processRunning" : items.every(({ view }) => view.result || view.status) ? "executionCompleted" : "toolQueued")}</span>
			<FiChevronRight aria-hidden="true" />
		</button>
		<div hidden={!open}>{items.map(item => <ToolCallBlock key={item.block.id} {...item} />)}</div>
	</section>;
}
