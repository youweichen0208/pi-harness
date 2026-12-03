import { highlightLine } from "../hljs-lite";
import { copyText } from "../clipboard";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FiCheck, FiChevronDown, FiChevronRight, FiCopy } from "react-icons/fi";
import { LuSquareTerminal, LuWrapText } from "react-icons/lu";
import { commandReading, consecutiveAttempts } from "../command-reading";
import { useChatT } from "../i18n";
import { BackgroundContext, WorkspacePathContext } from "../workspace-context";
import { bashCommand } from "../bash-steps";
import { commandPresentation, commandPreview, isLikelyErrorLine, commandDuration, elapsedLabel } from "../bash-presentation";
import { latestOutputLine, outputSilenceSeconds } from "../live-tool-output";
import type { UiToolCallBlock } from "../types";
import { toolDuration, type ToolView } from "./ToolCallBlock";
import { ToolOutputDownload } from "./ToolOutputDownload";

type Item = { currentStep?: boolean; messageId?: string; /** Display command for calls that are not literal shell commands (`bash_task`). */ command?: string; block: UiToolCallBlock; view: ToolView };
const seconds = (ms: number) => ms < 1000 ? "" : commandDuration(ms);

/** Seconds since mount while `active` — live elapsed timer for running rows. */
function useLiveSeconds(active: boolean) {
	const [elapsed, setElapsed] = useState(0);
	useEffect(() => {
		if (!active) { setElapsed(0); return; }
		const started = Date.now();
		const update = () => setElapsed(Math.floor((Date.now() - started) / 1000));
		update();
		const timer = window.setInterval(update, 1000);
		return () => window.clearInterval(timer);
	}, [active]);
	return elapsed;
}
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
	if (view.status && !view.status.running) return view.status.isError ? "err" : "ok";
	// Calls in an aborted/errored message never executed (issue #66) — show
	// them as empty rather than a misleading error mark.
	if (view.abandoned) return "empty";
	return view.streaming ? "run" : "err";
}

type CommandIndicatorState = "pending" | "running" | "success" | "background" | "failed" | "cancelled";
function commandIndicatorState(view: ToolView, state: ReturnType<typeof stateOf>): CommandIndicatorState {
	if (state === "empty") return "pending";
	switch (view.background?.state) {
		case "background": return "background";
		case "foreground": return "running";
		case "done": return "success";
		case "stopped": return "cancelled";
		case "failed":
		case "timed_out":
		case "interrupted": return "failed";
	}
	if (view.result) return view.result.isError ? "failed" : "success";
	if (view.status) return view.status.running ? "running" : view.status.isError ? "failed" : "success";
	if (state === "ok") return "success";
	if (state === "err") return "failed";
	return "pending";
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
	const t = useChatT();
	const cwd = useContext(WorkspacePathContext);
	const attempts = consecutiveAttempts(items, commandAttemptKey);
	const [open, setOpen] = useState(active);
	useEffect(() => setOpen(active), [active]);
	const [all, setAll] = useState(false);
	const [revealed, setRevealed] = useState<string>();
	const latest = attempts.map(group => group[group.length - 1]);
	const failed = latest.filter(({ view }) => stateOf(view) === "err").length;
	const running = latest.some(({ view }) => stateOf(view) === "run");
	const skipped = latest.length > 0 && latest.every(({ view }) => view.abandoned && !view.result && !view.status);
	const state = failed ? "err" : running ? "run" : skipped ? "empty" : "ok";
	const durations = items.map(({ view }) => toolDuration(view));
	const measured = durations.every((ms) => ms !== undefined);
	useEffect(() => {
		const jump = (event: Event) => {
			const id = (event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId;
			if (items.some(({ block }) => block.id === id)) { setOpen(true); setAll(true); setRevealed(id); }
		};
		window.addEventListener("pi:reveal-tool", jump);
		return () => window.removeEventListener("pi:reveal-tool", jump);
	}, [items]);
	return <section className={`bash-group ${state} ${!open ? "historical-step" : ""}`}>
		{!flat && <button type="button" className="bash-group-head" aria-expanded={open} onClick={() => setOpen(!open)}>
			<span className={`bash-state ${state}`} aria-label={t(failed ? "error" : running ? "running" : skipped ? "toolNotExecuted" : "done")}>{failed ? "✗" : running ? <LuSquareTerminal className="bash-row-icon" aria-hidden="true" /> : skipped ? "−" : "✓"}</span>
			<strong>{!open ? commandReading(commandPresentation(items[0].command ?? bashCommand(items[0].block.argumentsText) ?? "", cwd).command).title : t(running ? "bashGroupRunning" : "bashGroupCount", { n: items.length })}</strong>{!open && items.length > 1 && <span className="bash-group-count">{t("changesCommands", { n: items.length })}</span>}
			{failed > 0 && <span className="bash-state err">{t("bashGroupFailed", { n: failed })}</span>}
			{measured && seconds(durations.reduce<number>((sum, ms) => sum + (ms ?? 0), 0)) && <span className="bash-group-duration">{seconds(durations.reduce<number>((sum, ms) => sum + (ms ?? 0), 0))}</span>}
			{open ? <FiChevronDown /> : <FiChevronRight />}
		</button>}
		{(flat || open) && <div className="bash-group-items">
			{!all && attempts.length > 8 && <button type="button" className="bash-group-more" onClick={() => setAll(true)}>{t("bashGroupEarlier", { n: attempts.length - 8 })}</button>}
			{(all ? attempts : attempts.slice(-8)).map((group, index, visible) => {
				const item = group[group.length - 1];
				const previous = visible[index - 1]?.at(-1);
				const output = comparableOutput(item);
				const repeatedOutput = !!previous && !!output && output === comparableOutput(previous);
				const history = group.length > 1 && <div className="bash-attempt-history">{group.slice(0, -1).map(attempt =>
					<BashRow key={attempt.block.id} {...attempt} revealed={attempt.block.id === revealed} historical />)}</div>;
				return <BashRow key={group[0].block.id} {...item} onKill={onKill} compact={flat} repeatedOutput={repeatedOutput}
					revealed={group.some(attempt => attempt.block.id === revealed)} attempts={history ? group.length : undefined} history={history} />;
			})}
		</div>}
	</section>;
}

function BashRow({ block, view, currentStep, onKill, revealed, messageId, attempts, historical, history, compact, repeatedOutput, command: commandOverride }: Item & { onKill?: () => void; revealed: boolean; attempts?: number; historical?: boolean; history?: ReactNode; compact?: boolean; repeatedOutput?: boolean }) {
	const t = useChatT();
	const cwd = useContext(WorkspacePathContext);
	const { control } = useContext(BackgroundContext);
	const task = view.background;
	const state = historical && !view.result ? "empty" : stateOf(view);
	const indicator = commandIndicatorState(view, state);
	const indicatorLabel = indicator === "pending" ? t(state === "empty" ? "toolNotExecuted" : "toolQueued")
		: indicator === "running" ? t("running")
			: indicator === "success" ? t("done")
				: indicator === "background" ? t("backgroundTask")
					: indicator === "cancelled" ? t("cancelled") : t("error");
	const output = task ? [task.output, task.error].filter(Boolean).join("\n") : view.result?.content.map((part) => part.type === "text" && typeof part.text === "string" ? part.text : "").join("") ?? view.liveOutput ?? "";
	const lines = output ? output.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
	// A failed/never-executed command with no output has nothing to expand: the
	// status light and command already express the outcome. Auto-opening it only
	// repeated the command in a Shell card under an 「✗ Error」 footer (user
	// screenshot: interrupted `npm run dev`, 0 行). Retries keep their history.
	const quietFailure = (state === "err" || state === "empty") && lines.length === 0 && !history;
	// In a process group the group opens on failure; rows stay compact until clicked or revealed.
	const [open, setOpen] = useState(state === "err" && !compact && !quietFailure);
	const [all, setAll] = useState(false);
	const [showRepeated, setShowRepeated] = useState(false);
	const outputVisible = !repeatedOutput || showRepeated || revealed;
	const [requestOpen, setRequestOpen] = useState(false);
	const [wrapOutput, setWrapOutput] = useState(true);
	const [copyError, setCopyError] = useState<"command" | "output" | null>(null);
	const [copied, setCopied] = useState<"command" | "output" | null>(null);
	const copyTimer = useRef<ReturnType<typeof setTimeout>>();
	useEffect(() => () => clearTimeout(copyTimer.current), []);
	useEffect(() => { if (state === "err" && !compact && !quietFailure || revealed) setOpen(true); }, [state, revealed, compact, quietFailure]);
	useEffect(() => {
		const jump = (event: Event) => { if ((event as CustomEvent).detail?.toolCallId === block.id) { setOpen(true); if ((event as CustomEvent).detail?.search) { setAll(true); setRequestOpen(true); } } };
		window.addEventListener("pi:reveal-tool", jump);
		return () => window.removeEventListener("pi:reveal-tool", jump);
	}, [block.id]);
	const command = commandOverride ?? bashCommand(block.argumentsText) ?? block.argumentsText ?? "bash";
	// `output`/`lines` are computed above the open state so quiet failures never auto-expand.
	const display = commandPresentation(command, cwd);
	const subtitle = commandPreview(command, cwd);
	const commandLines = display.command.trimEnd().split(/\r?\n/);
	// Shell card: real bash line breaks, not a JSON-escaped string.
	const rawCommandLines = command.trimEnd().split(/\r?\n/);
	const commandHtml = useMemo(() => highlightLine(command, "bash"), [command]);
	const subtitleHtml = useMemo(() => highlightLine(subtitle, "bash"), [subtitle]);
	const requestTimeout = useMemo(() => { try { const a = JSON.parse(block.argumentsText ?? "{}"); return typeof a.timeout === "number" ? a.timeout : undefined; } catch { return undefined; } }, [block.argumentsText]);
	// Long commands clamp the Shell command to a 6-line preview with an expand toggle.
	const longRequest = rawCommandLines.length > 6;
	// issue #106: a running command shows its elapsed time and latest output
	// line right on the row, and tails (not heads) the output when expanded.
	const executing = state === "run" && indicator !== "pending";
	const mountedSeconds = useLiveSeconds(executing && view.connected !== false);
	const liveSeconds = task && executing && view.connected !== false ? Math.max(0, Math.floor((Date.now() - task.startedAt) / 1000)) : mountedSeconds;
	// 静默计时自己走：它只取决于「上次输出在多久以前」，原来只在别的状态变化时重算，
	// 于是「已有 30s 未收到新输出」永远等不到出现的那一刻（非用户操作触发的提示）。
	const nowTick = useNowTick(executing ? 1000 : undefined);
	const quietSeconds = outputSilenceSeconds(view.lastOutputAt, nowTick);
	const feedback = task?.state === "background" ? "" : executing
		? view.connected === false ? t("bashConnectionLost")
			: quietSeconds !== undefined ? t("bashNoOutputFor", { time: elapsedLabel(quietSeconds) })
				: !view.liveOutput && liveSeconds >= 30 ? t("bashWaitingFirstOutput")
				: view.lastOutputAt === undefined || !view.liveOutput ? t("waitingOutput") : ""
		: !view.result && view.status && !view.status.running ? t("bashCommandFinished") : "";
	const liveText = executing && view.connected !== false ? "streaming-color" : undefined; // 只用来命中静态灰样式，本身不带动画
	const runningStats = indicator === "pending" ? t("toolQueued") : view.connected === false ? t("bashConnectionLost") : liveSeconds > 0 ? `${t("processRunning")} ${elapsedLabel(liveSeconds)}` : t("processRunning");
	// 「只显示最新一行」是按运行时状态定的，不是按展开状态：组收起时行也是收起的，
	// 那时这行 textContent 正是组头要镜像的进展；行自己展开时不再重复。
	const liveLine = executing ? latestOutputLine(task?.output ?? view.liveOutput ?? "") : "";
	const shownLines = all ? lines : state === "run" ? lines.slice(-6) : lines.slice(0, 6);
	const lineOffset = !all && state === "run" ? lines.length - shownLines.length : 0;
	// 运行中的尾部输出预留到 6 行的高度：不预留的话卡每多一行就长一行，把下面
	// 已经读到的正文一路顶下去——展开命令、停在底部看它跑时，那就是「一直晃」。
	// 行高由字体决定（实测 ≈21.44px，不是声明的 20px），所以在 DOM 里量 1 行；
	// 用 getBoundingClientRect（亚像素）而不是 offsetHeight（取整成 21）——取整后
	// 攒满 6 行仍会差出 2.6px 再跳一下。量不到时不预留。
	const tailRef = useRef<HTMLDivElement>(null);
	const [lineBox, setLineBox] = useState<number>();
	useLayoutEffect(() => {
		const row = tailRef.current?.querySelector<HTMLElement>(".bash-numbered-line");
		const measured = row ? row.getBoundingClientRect().height : 0;
		if (measured > 0) setLineBox((prev) => (prev === measured ? prev : measured));
	});
	const tailStyle = state === "run" && !all && lineBox ? { minHeight: `${lineBox * 6}px` } : undefined;
	const details = view.result?.details as { exitCode?: number; fullOutputPath?: string; fullOutputError?: string; truncation?: { truncated?: boolean } } | undefined;
	const exitCode = task?.exitCode ?? details?.exitCode ?? view.status?.exitCode;
	// 成功命令不单独占一行报「退出码 0」：0 是默认结果，行首绿灯已经说完了。
	// `backgroundCommands`／`tool_status`／结果 details 三者不同步时，0 会短暂落在
	// 一条已完成的命令上，于是在命令行和它的输出之间闪出一行孤零零的
	// 「退出码 0」（用户截图）。只保留非零退出码，而且不新起一行，跟在命令后面。
	const notableExitCode = exitCode !== undefined && exitCode !== 0 ? exitCode : undefined;
	const truncated = task?.fullOutputPath || details?.fullOutputPath || details?.truncation?.truncated || view.result?.content.some((part) => part.type === "text" && part.truncated);
	const copy = async (kind: "command" | "output", doc: Document) => {
		setCopyError(null);
		try { await copyText(kind === "command" ? command : output, doc); setCopied(kind); clearTimeout(copyTimer.current); copyTimer.current = setTimeout(() => setCopied(null), 1500); } catch { setCopied(null); setCopyError(kind); }
	};
	return <div className={`bash-row ${state}`} data-tool-call-id={block.id} data-msg-id={messageId} data-bash-live={feedback || undefined} onMouseEnter={() => window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId: block.id } }))} onMouseLeave={() => window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId: null } }))}>
		<button type="button" className="bash-row-head" title={command} aria-expanded={open && !quietFailure} disabled={quietFailure} onClick={() => setOpen(!open)}>
			<span className={`command-status-dot ${indicator}`} role="img" aria-label={indicatorLabel} title={indicatorLabel} />
			<span className="bash-row-subtitle" title={command}>{state === "ok" && !currentStep ? <span className="bash-syntax" dangerouslySetInnerHTML={{ __html: subtitleHtml }} /> : <span className={liveText ?? (state === "ok" && currentStep ? "current-command-step" : undefined)}>{subtitle}</span>}</span>
			{state !== "ok" && <>
				{attempts && <span className="bash-attempt-count">{t("commandAttempts", { n: attempts })}</span>}
				{commandLines.length > 1 && <span className="bash-extra-lines">{t("bashExtraLines", { n: commandLines.length - 1 })}</span>}
				{!open && feedback && <span className="bash-live-line"><span className={liveText}>{feedback}</span></span>}
				{!feedback && liveLine && !open && <span className="bash-live-line" title={liveLine}>{liveLine}</span>}
				{notableExitCode !== undefined && !compact && <span className="bash-row-exit">{t("bashExitCode", { n: notableExitCode })}</span>}
				{compact ? <span className={`bash-row-stats${liveText ? " streaming-color" : ""}`}>{state === "run" ? runningStats : state === "empty" && view.abandoned ? t("toolNotExecuted") : state === "err" && notableExitCode !== undefined ? `exit ${notableExitCode}` : (toolDuration(view) ?? 0) >= 100 ? commandDuration(toolDuration(view)!) : t("toolLineCount", { n: lines.length })}</span> : <span className={`bash-row-stats${liveText ? " streaming-color" : ""}`}>{state === "run" ? runningStats : state === "empty" && view.abandoned ? t("toolNotExecuted") : state === "err" && notableExitCode !== undefined ? t("bashExitCode", { n: notableExitCode }) : t("toolLineCount", { n: lines.length })}{toolDuration(view) !== undefined && seconds(toolDuration(view)!) ? ` · ${seconds(toolDuration(view)!)}` : ""}</span>}
			</>}
			{/* GPT-style rows reserve the chevron slot on every state and fade it in on hover/focus/expand, so revealing it never nudges the command.
			    Quiet failures keep the slot but hide the glyph: there is nothing to expand. */}
			{open && !quietFailure ? <FiChevronDown /> : <FiChevronRight className={quietFailure ? "quiet-chevron" : undefined} />}
		</button>
		{/* An interrupted task with nothing but a status light has nothing to say here: the red
		    light already marks the failure and the expanded body keeps the output. The strip
		    renders ONLY controls now — a successful exit code used to live here and landed on
		    its own full-width line between a command and its output. */}
		{task && (task.state === "background" || task.state === "stopped" || state === "run") && <div className="bash-row-actions">
			{/* Auto-detach at 30s owns backgrounding; the card only offers a clickable entry into the live output. */}
			{task.state === "background" && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{t("backgroundTask")}{!output && " · " + t("backgroundEmpty")}</button>}
			{task.state === "stopped" && <span>{t("cancelled")}</span>}
		</div>}
		{(task?.fullOutputError || details?.fullOutputError) && <p role="status">{t("fullOutputSaveFailed")}: {task?.fullOutputError || details?.fullOutputError}</p>}
		{open && !quietFailure && <div className="bash-row-body">
			{feedback && <div className="bash-output-feedback"><span className={liveText}>{feedback}</span></div>}
			{display.directory && <div className="bash-row-directory">{t("bashGroupCwd", { path: display.directory })}</div>}
			<section className="bash-detail-card bash-shell-card tool-card">
				<header className="bash-detail-heading bash-shell-heading tool-card-head"><strong>Shell</strong><div className="bash-detail-controls tool-card-actions">
					{requestTimeout !== undefined && <span className="bash-request-meta">timeout {requestTimeout}s</span>}
					<button type="button" aria-label={t("toolWrap")} title={t("toolWrap")} aria-pressed={wrapOutput} onClick={() => setWrapOutput(value => !value)}><LuWrapText aria-hidden="true" />{t("toolWrap")}</button>
					<button type="button" className={`bash-shell-copy${copied === "command" ? " copied" : ""}${copyError === "command" ? " copy-error" : ""}`} aria-label={t(copyError === "command" ? "copyFailed" : copied === "command" ? "copied" : "bashCopyCommand")} title={t("bashCopyCommand")} onClick={event => void copy("command", event.currentTarget.ownerDocument)}>{copied === "command" ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}{t(copyError === "command" ? "copyFailed" : copied === "command" ? "copied" : "bashCopyCommand")}</button>
					<button type="button" className={`bash-shell-copy${copied === "output" ? " copied" : ""}${copyError === "output" ? " copy-error" : ""}`} aria-label={t(copyError === "output" ? "copyFailed" : copied === "output" ? "copied" : "bashCopyOutput")} title={t("bashCopyOutput")} disabled={!output} onClick={event => void copy("output", event.currentTarget.ownerDocument)}>{copied === "output" ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}{t(copyError === "output" ? "copyFailed" : copied === "output" ? "copied" : "bashCopyOutput")}</button>
				</div></header>
				<div className="bash-shell-command tool-card-content"><span className="bash-detail-prompt" aria-hidden="true">$</span><pre className={`bash-request-code bash-syntax${longRequest && !requestOpen ? " clamped" : ""}`} dangerouslySetInnerHTML={{ __html: commandHtml }} /></div>
				{longRequest && <button type="button" className="bash-group-more tool-card-footer" aria-expanded={requestOpen} onClick={() => setRequestOpen(value => !value)}>{requestOpen ? t("collapseCode") : t("bashRemainingLines", { n: rawCommandLines.length - 6 })}</button>}
				<div className="bash-response-card tool-card-content">
					{repeatedOutput && !revealed && <button type="button" className="bash-group-more tool-card-footer" aria-expanded={showRepeated} onClick={() => setShowRepeated(value => !value)}>{t(showRepeated ? "bashHideRepeatedOutput" : "bashShowRepeatedOutput")}</button>}
					{outputVisible && lines.length > 0 && <div ref={tailRef} style={tailStyle} className={`bash-numbered-output${wrapOutput ? " wrap" : ""}`} data-msg-id={view.result?.id}>{shownLines.map((line, i) => <div key={lineOffset + i} className={`bash-numbered-line${isLikelyErrorLine(line) ? " error" : ""}`}><code>{line}</code></div>)}</div>}
					{/* 运行中不出「展开代码」页脚：尾部输出本来就在滚，页脚出现会再长高 34px，
					    叠在上面那条 min-height 之外继续顶动正文。回合结束（state 不再是 run）后才出现。 */}
					{outputVisible && lines.length > 6 && state !== "run" && <button type="button" className="bash-group-more tool-card-footer" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? t("collapseCode") : t("expandCode")}</button>}
					{((truncated && view.result?.toolOutputUrl) || (state === "run" && !task && onKill)) && <div className="bash-row-actions">
						{truncated && view.result?.toolOutputUrl && <ToolOutputDownload url={view.result.toolOutputUrl} />}
						{state === "run" && !task && onKill && <button type="button" onClick={onKill}>{t("stop")}</button>}
					</div>}
				</div>
				{(state === "err" || state === "empty") && <footer className={`bash-shell-status ${state}`}>{state === "err" ? `✗ ${notableExitCode !== undefined ? t("bashExitCode", { n: notableExitCode }) : t("error")}` : `− ${t("toolNotExecuted")}`}</footer>}
			</section>
			{history}
		</div>}
	</div>;
}
