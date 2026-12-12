import { TraceMeta } from "./TraceMeta";
import { summarizeTrace } from "../trace-groups";
import { ToolCardHeader } from "./ToolCardHeader";
import { useEffect, useMemo, useContext, useState } from "react";
import { FiChevronRight, FiMoreHorizontal } from "react-icons/fi";
import { LuSquarePen, LuSquarePlus } from "react-icons/lu";
import type { UiToolCallBlock } from "../types";
import { useChatT } from "../i18n";
import { WorkspacePathContext } from "../workspace-context";
import { toolPathLabel } from "../read-presentation";
import { outputPath } from "../task-outputs";
import { editWriteChange, clampDiffPreview, EDIT_WRITE_PREVIEW_LINES, type ChangeLine, type EditWriteChange } from "../edit-write-presentation";
import { ChangeDiff } from "./ChangeDiff";
import { ChangeSummaryCard } from "./ChangeSummaryCard";
import type { ToolView } from "./ToolCallBlock";

type Item = { block: UiToolCallBlock; view: ToolView };

function status(item: Item) {
	const error = item.view.result?.isError || item.view.status?.isError;
	// Calls in an aborted/errored message that never got a result were never
	// executed (issue #66) — not "running", not "queued".
	if (item.view.abandoned && !item.view.result && !item.view.status) return "skipped";
	if (!item.view.result && item.view.status?.running) return "running";
	return error ? "err" : item.view.result ? "done" : item.view.status ? "finished" : "pending";
}

function Lines({ lines, path }: { lines: ChangeLine[]; path: string }) {
	const [gaps, setGaps] = useState<Set<string>>(new Set());
	return <ChangeDiff file={{ path, lines, added: 0, removed: 0, counted: false }} gaps={gaps} expandGap={id => setGaps(previous => new Set([...previous, id]))} />;
}

function ChangeBody({ change, state, path, toolId, generating = false }: { change: EditWriteChange; state: string; path: string; toolId: string; generating?: boolean }) {
	const t = useChatT();
	const [expanded, setExpanded] = useState(false);
	// 一次编辑/写入可能几百行：内联卡片默认只给前 EDIT_WRITE_PREVIEW_LINES 行，
	// 其余折叠成「展开其余 N 行」；完整的 diff 仍在改动面板与文件预览里。
	const diffLines = change.hunks.flatMap(hunk => hunk.lines);
	const previewLines = expanded ? diffLines : clampDiffPreview(diffLines);
	if (!change.error && !change.empty && state === "done") return <div className="change-card-body tool-card-content"><ChangeSummaryCard bare inlineDiff files={[{
		path, added: change.added, removed: change.removed, counted: true,
		lines: previewLines, unlocated: change.fromArguments,
		truncated: change.diffTruncated, toolIds: [toolId],
	}]} footer={diffLines.length > EDIT_WRITE_PREVIEW_LINES ? <button type="button" className="change-more tool-card-footer" onClick={() => setExpanded(value => !value)}>{expanded ? t("collapseCode") : t("expandRemainingLines", { n: diffLines.length - EDIT_WRITE_PREVIEW_LINES })}</button> : undefined} /></div>;
	const allLines = diffLines.length;
	let remaining = expanded ? Infinity : EDIT_WRITE_PREVIEW_LINES;
	// 头部已经显示 `+N −M`，hunk 头已经显示行号／函数名，diff 行本身也带红绿和
	// `+`/`−` 标记。再单独列一行「删除 N · 新增 N」是把同一件事说三遍，正文从这里开始。
	const failure = change.errorText.split("\n").find((line) => line.trim()) || t("changeFailed");
	return <div className="change-card-body tool-card-content">
		{change.error && <div className="change-error">{failure}</div>}
		{change.empty ? <div className="change-empty">{change.error ? t("changeNoOriginal") : generating ? t("changeWaiting") : change.kind === "write" ? `${t("emptyFile")} (${change.path.split("/").at(-1)})` : state === "done" ? t("changeNoDiff") : state === "skipped" ? t("changeNotExecuted") : t("changeWaiting")}</div> : change.hunks.map((hunk, index) => {
			if (remaining <= 0) return null;
			const visible = hunk.lines.slice(0, remaining);
			remaining -= visible.length;
			return <div className="change-hunk" key={index}><div className="change-hunk-head">{change.error ? change.kind === "write" ? t("changeAttemptedWrite") : t("changeOriginal") : change.kind === "write" ? t("changeWrittenLines", { n: change.added }) : change.fromArguments ? t("changeReplacement") : t("changeAtLine", { n: hunk.line })}{hunk.functionName && <span> · {hunk.functionName}</span>}</div><Lines lines={visible} path={change.path} /></div>;
		})}
		{change.diffTruncated && <div className="change-empty">{t("truncated")}</div>}
		{allLines > EDIT_WRITE_PREVIEW_LINES && <button type="button" className="change-more tool-card-footer" onClick={() => setExpanded((value) => !value)}>{expanded ? t("collapseCode") : t("expandRemainingLines", { n: allLines - EDIT_WRITE_PREVIEW_LINES })}</button>}
	</div>;
}

type EditCardProps = { item: Item; compact?: boolean; retried?: boolean; live?: boolean };
function perFileItems(item: Item): Item[] {
	const result = item.view.result;
	const details = result?.details as { perFileResults?: Record<string, unknown>[] } | undefined;
	if (!result || !Array.isArray(details?.perFileResults) || !details.perFileResults.length) return [item];
	return details.perFileResults.map(file => ({ ...item, view: { ...item.view, result: { ...result, details: file,
		isError: file.isError === true, content: typeof file.errorText === "string" ? [{ type: "text", text: file.errorText }] : result.content } } }));
}

export function EditWriteCard(props: EditCardProps) {
	const t = useChatT();
	const details = props.item.view.result?.details as { omitted?: number } | undefined;
	return <>{perFileItems(props.item).map((item, index) => <EditFileCard key={index} {...props} item={item} />)}
		{!!details?.omitted && <small>{t("toolOutputTruncated")}</small>}</>;
}

function EditFileCard({ item, compact = false, retried = false, live = false }: EditCardProps) {
	const t = useChatT();
	const change = useMemo(() => editWriteChange(item.block, item.view.result), [item.block, item.view.result]);
	// Show the change directly, including historical edits; an explicit collapse wins.
	const [manual, setManual] = useState<boolean | null>(null);
	const running = !retried && status(item) === "running";
	// 参数生成期：模型还在写 tool call，既没有 tool_status 也没有 result。卡片跟着
	// message_delta 的参数预览展开，绿色代码随生成逐段出现，而不是等工具跑完一次性
	// 铺开（docs/ui-design.md「参数生成期即展开」）。参数还没到时先显示「正在接收编辑
	// 参数…」，避免卡片过一会儿才弹开。未执行的调用是 skipped，不会落到这里。
	const generating = !retried && status(item) === "pending" && item.view.streaming;
	// 工具已结束（tool_status end）但结果消息还没落盘：这一小段窗口里如果折叠，卡片会
	// 「收起 → 结果到达后再展开」闪一下（真实模型实测到过）。运行中保持展开。
	const finishedLive = !retried && status(item) === "finished" && item.view.streaming && !change?.empty;
	const open = manual ?? (status(item) === "err" || generating || finishedLive || !change?.empty && (running || live || status(item) === "done"));
	useEffect(() => {
		const onJump = (event: Event) => {
			if ((event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId === item.block.id) setManual(true);
		};
		window.addEventListener("pi:jump-tool", onJump);
		return () => window.removeEventListener("pi:jump-tool", onJump);
	}, [item.block.id]);
	const cwd = useContext(WorkspacePathContext);
	if (!change) return null;
	const state = retried ? "retried" : status(item);
	const noDiff = change.kind === "edit" && change.empty && !change.error && state === "done";
	// 卡片标题栏只给工作区内的相对路径：一张 964px 宽的卡片里，
	// `/Users/youweichen/projects/pi-harness/` 这 38 个字符会把真正要看的那段
	// （`docs/ui-design.md`）挤到后面去。完整路径保留在悬停说明里，打开文件、
	// 高亮语言判定仍然用原值。工作区外的文件保持绝对路径——相对化后反而是错的。
	const absolute = change.path || item.block.name;
	// 末尾斜杠在某些调用传目录时会出现，渲染前去掉。
	const trimmed = absolute.replace(/\/+$/, "") || absolute;
	const path = outputPath(trimmed, cwd);
	return <div className={`change-card transcript-tool ${state}${open && !noDiff && !compact ? " tool-card" : ""}`} data-tool-call-id={item.block.id} onMouseEnter={() => window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId: item.block.id } }))} onMouseLeave={() => window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId: null } }))}>
		<ToolCardHeader open={open} disabled={noDiff} onToggle={() => setManual(!open)} trailing={<>
			{(state === "err" || state === "skipped") && <small>{t(state === "err" ? "toolFailedLabel" : "toolSkippedLabel")}</small>}
			<span className="change-counts">{!change.error && <>{change.added > 0 && <span className="add">+{change.added}</span>}{change.removed > 0 && <span className="del">−{change.removed}</span>}</>}</span>
			<details className={`change-raw${open && !noDiff && !compact ? " tool-card-actions" : ""}`}><summary aria-label={t("more")}><FiMoreHorizontal /></summary><div><strong>{t("changeRawArgs")}</strong><pre>{item.block.argumentsText}</pre>{change.output && <><strong>{t("changeRawOutput")}</strong><pre>{change.output}</pre></>}</div></details>
		</>}>
			<span className={`change-state ${state}`} aria-label={retried ? t("changeRetried") : state === "err" ? t("error") : state === "done" ? t("done") : state === "skipped" ? t("toolNotExecuted") : state === "running" ? t("running") : t("toolQueued")}>{state === "done" ? (item.block.name === "edit" ? <LuSquarePen className="change-state-icon" aria-hidden="true" /> : <LuSquarePlus className="change-state-icon" aria-hidden="true" />) : <i />}</span><span className={`change-verb${running || state === "pending" ? " tool-live-flow" : ""}`}>{item.block.name === "edit" ? t("changeEdit") : t("changeWrite")}</span><code title={absolute}><span className="change-path-text">{toolPathLabel(path.length > 32 ? absolute : path, cwd)}</span></code>
		</ToolCardHeader>
		{open && !noDiff && <ChangeBody change={change} state={state} path={path} toolId={item.block.id} generating={generating} />}
	</div>;
}

export function EditWriteGroup({ items, retriedIds }: { items: Item[]; retriedIds?: ReadonlySet<string> }) {
	const t = useChatT();
	const [open, setOpen] = useState(true);
	useEffect(() => {
		const onJump = (event: Event) => {
			const id = (event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId;
			if (id && items.some((item) => item.block.id === id)) setOpen(true);
		};
		window.addEventListener("pi:jump-tool", onJump);
		return () => window.removeEventListener("pi:jump-tool", onJump);
	}, [items]);
	const changes = items.flatMap(perFileItems).map(({ block, view }) => editWriteChange(block, view.result));
	const added = changes.reduce((sum, change) => sum + (change?.added ?? 0), 0);
	const removed = changes.reduce((sum, change) => sum + (change?.removed ?? 0), 0);
	const failed = items.some((item) => status(item) === "err" && !retriedIds?.has(item.block.id));
	// Skipped calls (never executed, issue #66) conclude the group — it must
	// not linger in "running" forever.
	const done = items.every((item) => ["done", "err", "skipped"].includes(status(item)));
	const skipped = items.every((item) => status(item) === "skipped");
	const running = items.some(item => status(item) === "running");
	const pending = items.some(item => status(item) === "pending");
	const verb = items.every((item) => item.block.name === "edit") ? t("changeEdit") : items.every((item) => item.block.name === "write") ? t("changeWrite") : t("taskChanges");
	return <div className={`change-group ${failed ? "err" : done ? "done" : running ? "running" : "pending"}`}><button type="button" className="change-group-head" aria-expanded={open} onClick={() => setOpen(!open)}><FiChevronRight className={open ? "open" : ""} /><small className="trace-meta">{t("traceEdit")}</small><strong className={running || pending ? "tool-live-flow" : undefined}>{verb} {items.length} {t("taskFiles")}</strong><TraceMeta summary={summarizeTrace(items.map(item => item.view))} /><span className="change-counts">{added > 0 && <span className="add">+{added}</span>}{removed > 0 && <span className="del">−{removed}</span>}</span>{(failed || skipped) && <span className="change-state">{t(failed ? "error" : "toolNotExecuted")}</span>}</button>{open && <div className="change-group-items">{items.map((item) => <EditWriteCard key={item.block.id} item={item} compact retried={retriedIds?.has(item.block.id)} />)}</div>}</div>;
}
