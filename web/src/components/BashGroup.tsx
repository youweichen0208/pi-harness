import { autoOpenTool, chatToolState, FullChatTools, toolStateLabel } from "../chat-tool-state";
import { highlightLine } from "../hljs-lite";
import { copyText } from "../clipboard";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FiCheck, FiMoreHorizontal, FiChevronDown, FiChevronRight, FiCopy } from "react-icons/fi";
import { LuCircleAlert, LuSquareTerminal, LuWrapText } from "react-icons/lu";
import { transcriptCommandLabel, consecutiveAttempts } from "../command-reading";
import { useT } from "../i18n";
import { WorkspacePathContext } from "../workspace-context";
import { bashCommand } from "../bash-steps";
import { commandPresentation, isLikelyErrorLine, commandDuration, elapsedLabel } from "../bash-presentation";
import { latestOutputLine, outputSilenceSeconds } from "../live-tool-output";
import type { UiToolCallBlock } from "../types";
import { toolDuration, type ToolView } from "./ToolCallBlock";
import { ToolOutputDownload } from "./ToolOutputDownload";

type Item = { currentStep?: boolean; messageId?: string; /** Display command for calls that are not literal shell commands (`bash_task`). */ command?: string; block: UiToolCallBlock; view: ToolView };
const seconds = (ms: number) => ms < 1000 ? "" : commandDuration(ms);

/** Wall clock that re-renders on an interval, or a single read when `intervalMs` is undefined. */
function useNowTick(intervalMs: number | undefined) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		setNow(Date.now());
		if (intervalMs === undefined) return;
		const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
		return () => window.clearInterval(timer);
	}, [intervalMs]);
	return now;
}

/** Run state of one call; shared with the process group header. */
export function stateOf(view: ToolView): "ok" | "err" | "run" | "empty" {
	if (view.background) return ["foreground", "background"].includes(view.background.state) ? "run" : view.background.state === "done" ? "ok" : "err";
	if (view.result) return view.result.isError ? "err" : "ok";
	if (view.status?.running) return "run";
	if (view.status && !view.status.running) return view.status.isError ? "err" : "ok";
	// Calls in an aborted/errored message never executed (issue #66) — show
	// them as empty rather than a misleading error mark.
	if (view.abandoned) return "empty";
	return view.streaming ? "run" : "err";
}

function commandAttemptKey(item: Item) {
	return item.view.background ? item.block.id : item.command ?? bashCommand(item.block.argumentsText) ?? item.block.argumentsText ?? item.block.id;
}

function comparableOutput({ view }: Item) {
	const result = view.result;
	if (view.background || !result || result.content.length !== 1) return;
	const details = result.details as { fullOutputPath?: string; fullOutputError?: string; truncation?: { truncated?: boolean } } | undefined;
	const part = result.content[0];
	if (part.type === "text" && !part.truncated && !details?.truncation?.truncated && !details?.fullOutputPath && !details?.fullOutputError) return part.text;
}

/** Latest attempt of each command, as its row shows it (retries collapse into one row). */
export function latestAttemptStates(items: Item[], _cwd: string) {
	return consecutiveAttempts(items, commandAttemptKey)
		.map(group => ({ state: stateOf(group[group.length - 1].view), view: group[group.length - 1].view }));
}

/** `flat`: rows only, inside a process group that owns the header and collapse. */
export function BashGroup({ items, onKill, active = false, flat = false }: { items: Item[]; onKill?: () => void; active?: boolean; flat?: boolean }) {
	const t = useT();
	const full = useContext(FullChatTools);
	const attempts = consecutiveAttempts(items, commandAttemptKey);
	const [open, setOpen] = useState(active);
	useEffect(() => setOpen(active), [active]);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
	const [revealed, setRevealed] = useState<string>();
	const [searchTarget, setSearchTarget] = useState<string>();
	const container = useRef<HTMLElement>(null);
	const pendingFocus = useRef<string>();
	const latest = attempts.map(group => group[group.length - 1]);
	const progressive = !full && attempts.length > 8;
	const visible = attempts.map((group, i) => !progressive || i < 3 || autoOpenTool(chatToolState(latest[i].view))
		|| (active && chatToolState(latest[i].view) === "queued")
		|| expandedIds.has(group[0].block.id) || group.some(item => item.block.id === revealed));
	useLayoutEffect(() => {
		const id = pendingFocus.current;
		if (!id) return;
		pendingFocus.current = undefined;
		container.current?.querySelector<HTMLButtonElement>(`[data-tool-call-id="${CSS.escape(id)}"] > .bash-row-head:enabled, .bash-range-toggle[data-first="${CSS.escape(id)}"]`)?.focus();
	}, [expandedIds]);
	const failed = latest.filter(({ view }) => stateOf(view) === "err").length;
	const running = latest.some(({ view }) => stateOf(view) === "run");
	const skipped = latest.length > 0 && latest.every(({ view }) => view.abandoned && !view.result && !view.status);
	const state = failed ? "err" : running ? "run" : skipped ? "empty" : "ok";
	const durations = items.map(({ view }) => toolDuration(view));
	const measured = durations.every((ms) => ms !== undefined);
	useEffect(() => {
		const jump = (event: Event) => {
			const id = (event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId;
			if (items.some(({ block }) => block.id === id)) {
				setOpen(true);
				setRevealed(id);
				setSearchTarget((event as CustomEvent).detail?.search ? id : undefined);
			}
		};
		window.addEventListener("pi:reveal-tool", jump);
		return () => window.removeEventListener("pi:reveal-tool", jump);
	}, [items]);
	return <section ref={container} className={`bash-group ${state} ${!open ? "historical-step" : ""}`}>
		{!flat && <button type="button" className="bash-group-head" aria-expanded={open} onClick={() => setOpen(!open)}>
			<span className={`bash-state ${state}`} aria-label={t(failed ? "error" : running ? "running" : skipped ? "toolNotExecuted" : "done")}>{failed ? "✗" : running ? <LuSquareTerminal className="bash-row-icon" aria-hidden="true" /> : skipped ? "−" : "✓"}</span>
			<strong>{!open ? transcriptCommandLabel(items[0].command ?? bashCommand(items[0].block.argumentsText) ?? items[0].block.argumentsText ?? "bash", t) : t(running ? "bashGroupRunning" : "bashGroupCount", { n: items.length })}</strong>{!open && items.length > 1 && <span className="bash-group-count">{t("changesCommands", { n: items.length })}</span>}
			{failed > 0 && <span className="bash-state err">{t("bashGroupFailed", { n: failed })}</span>}
			{measured && seconds(durations.reduce<number>((sum, ms) => sum + (ms ?? 0), 0)) && <span className="bash-group-duration">{seconds(durations.reduce<number>((sum, ms) => sum + (ms ?? 0), 0))}</span>}
			{open ? <FiChevronDown /> : <FiChevronRight />}
		</button>}
		{(flat || open) && <div className="bash-group-items">
			{attempts.map((group, index) => {
				if (!visible[index]) {
					if (index > 0 && !visible[index - 1]) return null;
					let end = index + 1;
					while (end < attempts.length && !visible[end]) end++;
					const ids = attempts.slice(index, end).map(batch => batch[0].block.id);
					return <button type="button" key={`gap-${ids[0]}`} className="bash-group-more bash-range-toggle" data-first={latest[index].block.id} onClick={() => {
						pendingFocus.current = latest[index].block.id;
						setExpandedIds(previous => new Set([...previous, ...ids]));
					}}>{t("bashShowRange", { n: ids.length })}</button>;
				}
				const item = latest[index];
				const previous = visible[index - 1] ? latest[index - 1] : undefined;
				const output = comparableOutput(item);
				const repeatedOutput = !!previous && !!output && output === comparableOutput(previous);
				const history = group.length > 1 && <div className="bash-attempt-history">{group.slice(0, -1).map(attempt =>
					<BashRow key={attempt.block.id} {...attempt} revealed={attempt.block.id === revealed} searchTarget={attempt.block.id === searchTarget} historical />)}</div>;
				return <BashRow key={group[0].block.id} {...item} onKill={onKill} compact={flat} repeatedOutput={repeatedOutput} searchTarget={item.block.id === searchTarget}
					revealed={group.some(attempt => attempt.block.id === revealed)} attempts={history ? group.length : undefined} history={history} />;
			})}
			{progressive && expandedIds.size > 0 && <button type="button" className="bash-group-more" onClick={() => {
				pendingFocus.current = latest.find((item, i) => i >= 3 && !autoOpenTool(chatToolState(item.view)))?.block.id;
				setRevealed(undefined);
				setExpandedIds(new Set());
			}}>{t("bashCollapseRanges")}</button>}
		</div>}
	</section>;
}

function BashRow({ block, view, currentStep, onKill, revealed, searchTarget, messageId, attempts, historical, history, compact, repeatedOutput, command: commandOverride }: Item & { onKill?: () => void; revealed: boolean; searchTarget?: boolean; attempts?: number; historical?: boolean; history?: ReactNode; compact?: boolean; repeatedOutput?: boolean }) {
	const t = useT();
	const cwd = useContext(WorkspacePathContext);
	const task = view.background;
	const full = useContext(FullChatTools);
	const visual = chatToolState(view);
	const state = historical && !view.result ? "empty" : stateOf(view);
	const indicator = visual === "queued" ? "pending" : visual;
	const indicatorLabel = t(visual === "success" ? "done" : toolStateLabel[visual]);
	const output = task ? [task.output, task.error].filter(Boolean).join("\n") : view.result?.content.map((part) => part.type === "text" && typeof part.text === "string" ? part.text : "").join("") ?? view.liveOutput ?? "";
	const lines = output ? output.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
	// A failed/never-executed command with no output has nothing to expand: the
	// status light and command already express the outcome. Auto-opening it only
	// repeated the command in a Shell card under an 「✗ Error」 footer (user
	// screenshot: interrupted `npm run dev`, 0 行). Retries keep their history.
	const command = commandOverride ?? bashCommand(block.argumentsText) ?? block.argumentsText ?? "bash";
	const subtitle = transcriptCommandLabel(command, t);
	const quietFailure = visual !== "failed" && subtitle === command && (state === "err" || state === "empty") && lines.length === 0 && !history;
	// In a process group the group opens on failure; rows stay compact until clicked or revealed.
	const [manual, setOpen] = useState<boolean>();
	const open = manual ?? (full || (visual !== "background" && autoOpenTool(visual)));
	const [all, setAll] = useState(false);
	const [showRepeated, setShowRepeated] = useState(false);
	const outputVisible = full || visual !== "success" || !repeatedOutput || showRepeated || revealed;
	const [requestOpen, setRequestOpen] = useState(false);
	const [wrapOutput, setWrapOutput] = useState(true);
	const [copyError, setCopyError] = useState<"command" | "output" | null>(null);
	const [copied, setCopied] = useState<"command" | "output" | null>(null);
	const copyTimer = useRef<ReturnType<typeof setTimeout>>();
	useEffect(() => () => clearTimeout(copyTimer.current), []);
	useEffect(() => {
		if (revealed) setOpen(true);
		if (searchTarget) { setAll(true); setRequestOpen(true); }
	}, [revealed, searchTarget]);
	useEffect(() => {
		const jump = (event: Event) => { if ((event as CustomEvent).detail?.toolCallId === block.id) { setOpen(true); if ((event as CustomEvent).detail?.search) { setAll(true); setRequestOpen(true); } } };
		window.addEventListener("pi:reveal-tool", jump);
		return () => window.removeEventListener("pi:reveal-tool", jump);
	}, [block.id]);
	const display = commandPresentation(command, cwd);
	const commandLines = display.command.trimEnd().split(/\r?\n/);
	// Shell card: real bash line breaks, not a JSON-escaped string.
	const rawCommandLines = command.trimEnd().split(/\r?\n/);
	const backgroundOpen = visual === "background" && open;
	const commandInHeader = backgroundOpen && subtitle === command;
	const commandHtml = useMemo(() => open && !commandInHeader ? highlightLine(command, "bash") : "", [command, open, commandInHeader]);
	// Long commands clamp the Shell command to a 6-line preview with an expand toggle.
	const longRequest = rawCommandLines.length > 6;
	// issue #106: a running command shows its elapsed time and latest output
	// line right on the row, and tails (not heads) the output when expanded.
	const executing = visual === "running" || visual === "background";
	const online = view.connected !== false;
	const foreground = online && visual === "running";
	const now = useNowTick(executing && online ? 1000 : undefined);
	const start = task?.startedAt ?? view.status?.startReceivedAt;
	const liveSeconds = start === undefined ? undefined : Math.max(0, Math.floor((now - start) / 1000));
	const outputTime = task?.lastOutputAtMs ?? view.lastOutputAt;
	const quietSeconds = outputSilenceSeconds(outputTime, now);
	const feedback = !executing ? "" : !online ? t("bashConnectionLost")
		: visual === "background" ? t("backgroundRunning")
		: quietSeconds !== undefined ? t("bashNoOutputFor", { time: elapsedLabel(quietSeconds) })
		: !output && (liveSeconds ?? 0) >= 30 ? t("bashWaitingFirstOutput")
		: outputTime !== undefined ? t("bashReceivingOutput") : t("waitingOutput");
	const runningStats = liveSeconds === undefined ? t(toolStateLabel[visual]) : t("bashRunningElapsed", { n: liveSeconds });
	const clock = executing && online && liveSeconds !== undefined
		? [Math.floor(liveSeconds / 60), liveSeconds % 60].map(n => String(n).padStart(2, "0")).join(":") : undefined;
	// 「只显示最新一行」是按运行时状态定的，不是按展开状态：组收起时行也是收起的，
	// 那时这行 textContent 正是组头要镜像的进展；行自己展开时不再重复。
	const liveLine = executing ? latestOutputLine(task?.output ?? view.liveOutput ?? "") : "";
	const collapsedFeedback = foreground && outputTime !== undefined && quietSeconds === undefined && liveLine ? liveLine : feedback;
	const livePreviewLines = visual === "running" && !full ? 1 : 6;
	const shownLines = all ? lines : state === "run" ? lines.slice(-livePreviewLines) : lines.slice(0, 7);
	const lineOffset = !all && state === "run" ? lines.length - shownLines.length : 0;
	const outputRows = useRef<HTMLDivElement>(null);
	const [overflows, setOverflows] = useState(false);
	const measurePreview = open && !quietFailure && outputVisible && lines.length > 0 && state !== "run";
	useLayoutEffect(() => {
		const rows = outputRows.current;
		if (!measurePreview || !rows) return;
		const measure = () => setOverflows(rows.offsetHeight > parseFloat(getComputedStyle(rows).lineHeight) * 7 + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(rows);
		return () => observer.disconnect();
	}, [measurePreview]);
	const details = view.result?.details as { exitCode?: number; fullOutputPath?: string; fullOutputError?: string; truncation?: { truncated?: boolean } } | undefined;
	const exitCode = task?.exitCode ?? details?.exitCode ?? view.status?.exitCode;
	// 成功命令不单独占一行报「退出码 0」：0 是默认结果，行首绿灯已经说完了。
	// `backgroundCommands`／`tool_status`／结果 details 三者不同步时，0 会短暂落在
	// 一条已完成的命令上，于是在命令行和它的输出之间闪出一行孤零零的
	// 「退出码 0」（用户截图）。只保留非零退出码，而且不新起一行，跟在命令后面。
	const notableExitCode = exitCode !== undefined && exitCode !== 0 ? exitCode : undefined;
	const failureLabel = visual === "failed"
		? [indicatorLabel, typeof exitCode === "number" && t("bashExitCode", { n: exitCode })].filter(Boolean).join(" · ")
		: undefined;
	const truncated = task?.fullOutputPath || details?.fullOutputPath || details?.truncation?.truncated || view.result?.content.some((part) => part.type === "text" && part.truncated);
	const copy = async (kind: "command" | "output", doc: Document) => {
		setCopyError(null);
		try { await copyText(kind === "command" ? command : output, doc); setCopied(kind); clearTimeout(copyTimer.current); copyTimer.current = setTimeout(() => setCopied(null), 1500); } catch { setCopied(null); setCopyError(kind); }
	};
	return <div className={`bash-row ${state}`} data-tool-call-id={block.id} data-tool-state={visual} data-msg-id={messageId} data-bash-live={collapsedFeedback || undefined} onMouseEnter={() => window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId: block.id } }))} onMouseLeave={() => window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId: null } }))}>
		<button type="button" className="bash-row-head" title={command} aria-label={failureLabel && `${subtitle} · ${failureLabel}`} aria-expanded={open && !quietFailure} disabled={quietFailure} onClick={() => setOpen(!open)}>
			<span className={`command-status-dot ${indicator}`} role="img" aria-label={indicatorLabel} title={indicatorLabel} />
			<span className="bash-row-content">
				<span className="bash-row-subtitle" data-summary={subtitle !== command || undefined} data-expanded-command={commandInHeader ? longRequest && !requestOpen ? "clamped" : "full" : undefined} title={subtitle}><span className={executing && online ? "tool-live-flow" : state === "ok" && currentStep ? "current-command-step" : undefined}>{subtitle}</span></span>
				{failureLabel && <span className="bash-failure-icon" title={failureLabel}><LuCircleAlert size={14} strokeWidth={1.5} aria-hidden="true" /></span>}
				{visual !== "success" && <>
					{attempts && <span className="bash-attempt-count">{t("commandAttempts", { n: attempts })}</span>}
					{commandLines.length > 1 && <span className="bash-extra-lines">{t("bashExtraLines", { n: commandLines.length - 1 })}</span>}
					{!open && visual !== "background" && collapsedFeedback && online && <span className="bash-live-line" title={collapsedFeedback}>{collapsedFeedback}</span>}
					{!failureLabel && notableExitCode !== undefined && !compact && <span className="bash-row-exit">{t("bashExitCode", { n: notableExitCode })}</span>}
					{!failureLabel && visual !== "finished" && !backgroundOpen && <span className="bash-row-stats">{visual === "background" && online ? [feedback, clock].filter(Boolean).join(" · ") : executing ? online ? runningStats : t("bashConnectionLost") : t(toolStateLabel[visual])}</span>}
				</>}
				{/* GPT-style rows reserve the chevron slot on every state and fade it in on hover/focus/expand, so revealing it never nudges the command.
				    Quiet failures keep the slot but hide the glyph: there is nothing to expand. */}
				{open && !quietFailure ? <FiChevronDown /> : <FiChevronRight className={quietFailure ? "quiet-chevron" : undefined} />}
			</span>
		</button>
		{(task?.fullOutputError || details?.fullOutputError) && <p role="status">{t("fullOutputSaveFailed")}: {task?.fullOutputError || details?.fullOutputError}</p>}
		{open && !quietFailure && <div className="bash-row-body">
			{display.directory && <div className="bash-row-directory">{t("bashGroupCwd", { path: display.directory })}</div>}
			<section className={backgroundOpen ? "bash-background-detail" : "bash-detail-card bash-shell-card tool-card"}>
				<header className="bash-detail-heading bash-shell-heading tool-card-head">{backgroundOpen
					? <span className="bash-background-status">{feedback}{clock && <time className="tool-live-clock">{clock}</time>}</span>
					: <strong>Shell</strong>}
					<div className="bash-detail-controls tool-card-actions">
					{!executing && visual !== "success" && visual !== "finished" && <span className={`bash-shell-status ${visual}`}>{failureLabel || t(toolStateLabel[visual])}</span>}
					<button type="button" className={`bash-shell-copy${copied === "command" ? " copied" : ""}${copyError === "command" ? " copy-error" : ""}`} aria-label={t(copyError === "command" ? "copyFailed" : copied === "command" ? "copied" : "bashCopyCommand")} title={t("bashCopyCommand")} onClick={event => void copy("command", event.currentTarget.ownerDocument)}>{copied === "command" ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}{t(copyError === "command" ? "copyFailed" : copied === "command" ? "copied" : "bashCopyCommand")}</button>
					<details className="bash-more-actions" onBlur={event => {
						if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
					}} onKeyDown={event => {
						if (event.key === "Escape") {
							event.currentTarget.open = false;
							event.currentTarget.querySelector("summary")?.focus();
						}
					}}>
						<summary title={t("more")} aria-label={t("more")}><FiMoreHorizontal aria-hidden="true" /></summary>
						<div>
							{state === "run" && lines.length > livePreviewLines && <button type="button" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? t("collapseCode") : t("expandAllLines", { n: lines.length })}</button>}
							<button type="button" aria-label={t("toolWrap")} title={t("toolWrap")} aria-pressed={wrapOutput} onClick={() => setWrapOutput(value => !value)}><LuWrapText aria-hidden="true" />{t("toolWrap")}</button>
							<button type="button" className={`bash-shell-copy${copied === "output" ? " copied" : ""}${copyError === "output" ? " copy-error" : ""}`} aria-label={t(copyError === "output" ? "copyFailed" : copied === "output" ? "copied" : "bashCopyOutput")} title={t("bashCopyOutput")} disabled={!output} onClick={event => void copy("output", event.currentTarget.ownerDocument)}>{copied === "output" ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}{t(copyError === "output" ? "copyFailed" : copied === "output" ? "copied" : "bashCopyOutput")}</button>
						</div>
					</details>
				</div></header>
				{!commandInHeader && <div className="bash-shell-command tool-card-content" data-wrap={wrapOutput || undefined}><span className="bash-detail-prompt" aria-hidden="true">$</span><pre className={`bash-request-code bash-syntax${longRequest && !requestOpen ? " clamped" : ""}`} dangerouslySetInnerHTML={{ __html: commandHtml }} /></div>}
				{longRequest && <button type="button" className="bash-group-more tool-card-footer" aria-expanded={requestOpen} onClick={() => setRequestOpen(value => !value)}>{requestOpen ? t("collapseCode") : t("bashRemainingLines", { n: rawCommandLines.length - 6 })}</button>}
				<div className="bash-response-card tool-card-content">
					{repeatedOutput && !revealed && <button type="button" className="bash-group-more tool-card-footer" aria-expanded={showRepeated} onClick={() => setShowRepeated(value => !value)}>{t(showRepeated ? "bashHideRepeatedOutput" : "bashShowRepeatedOutput")}</button>}
					{outputVisible && lines.length > 0 && <div className={`bash-numbered-output${wrapOutput ? " wrap" : ""}`} data-preview={state !== "run" && !all || undefined} data-msg-id={view.result?.id}><div ref={outputRows}>{shownLines.map((line, i) => <div key={lineOffset + i} className={`bash-numbered-line${isLikelyErrorLine(line) ? " error" : ""}`}><code>{line}</code></div>)}</div></div>}
					{/* 运行中不出「展开代码」页脚：尾部输出本来就在滚，页脚出现会再长高 34px，
					    运行时从更多菜单展开完整输出。回合结束（state 不再是 run）后才出现。 */}
					{measurePreview && (lines.length > 7 || overflows) && <button type="button" className="bash-group-more tool-card-footer" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? t("collapseCode") : t("expandAllLines", { n: lines.length })}</button>}
					{((truncated && view.result?.toolOutputUrl) || (state === "run" && !task && onKill)) && <div className="bash-row-actions">
						{truncated && view.result?.toolOutputUrl && <ToolOutputDownload url={view.result.toolOutputUrl} />}
						{state === "run" && !task && onKill && <button type="button" onClick={onKill}>{t("stop")}</button>}
					</div>}
				</div>
				{executing && !backgroundOpen && <div className="bash-output-feedback">
					{online && <span className="tool-live-spinner" aria-hidden="true" />}
					<span>{feedback}</span>
					{clock && <span className="tool-live-clock">{clock}</span>}
				</div>}
			</section>
			{history}
		</div>}
	</div>;
}
