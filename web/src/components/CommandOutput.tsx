import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LogLines } from "./CommandReader";
import { FiChevronRight } from "react-icons/fi";
import { executionText, useT } from "../i18n";
import { gitStatusLine, gitStatusSummary, numberedOutputLine, differentCommandDirectory, searchOutputKind, isLikelyErrorLine, selectVisibleOutputLines } from "../bash-presentation";
import { parseBashDiagnostics, parseLabeledBashSteps, type BashStepRun } from "../bash-steps";

function lineCount(n: number) {
	return n === 1 ? "1 line" : executionText("toolLineCount", { n });
}

/** Reserve a viewport as soon as the command starts. Following output
 * must never displace the answer or take over a user's own scroll. */
export function LiveCommandOutput({ text, feedback, wrap }: { text: string; feedback?: string; wrap: boolean }) {
	const element = useRef<HTMLPreElement>(null);
	const follow = useRef(true);
	useLayoutEffect(() => {
		const pre = element.current;
		if (pre && follow.current) pre.scrollTop = pre.scrollHeight;
	}, [text, wrap, feedback]);
	return <div className="execution-stream">
		<pre ref={element} tabIndex={0} aria-label={executionText("output")} onScroll={({ currentTarget: el }) => {
			follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
		}}><LogLines text={text} /></pre>
		{(feedback || !text) && <small role="status">{feedback || executionText("waitingOutput")}</small>}
	</div>;
}

export function CommandOutput({ args, command, output, cwd, wrap, failed, done, exitCode }: {
	args?: string; command: string; output: string; cwd: string; wrap: boolean; failed: boolean; done: boolean; exitCode?: number;
}) {
	const t = useT();
	const [raw, setRaw] = useState(false);
	const run = parseLabeledBashSteps(args, output, done, failed, exitCode);
	const diagnostics = failed && !run ? parseBashDiagnostics(output) : [];
	if (diagnostics.length) return <BashFailure diagnostics={diagnostics} output={output} wrap={wrap} />;
	return <>
		{run && <button type="button" className="command-output-mode" onClick={() => setRaw(!raw)}>{raw ? t("bashSteps") : t("bashShowRaw")}</button>}
		{run && !raw ? <BashSteps run={run} wrap={wrap} /> :
			<BashOutput output={output} wrap={wrap} cwd={differentCommandDirectory(args, cwd) ?? ""} searchOutput={searchOutputKind(args)} command={command} />}
	</>;
}

function BashSteps({ run, wrap }: { run: BashStepRun; wrap: boolean }) {
	const [selected, setSelected] = useState<number | null>(() => run.steps.findIndex((step) => step.state === "failed"));
	return <div className="bash-steps">{run.steps.map((step, index) => {
		const visible = selected === index;
		const symbol = step.state === "done" ? "✓" : step.state === "failed" ? "×" : step.state === "running" ? "⋯" : "–";
		return <div key={`${step.label}-${index}`} className={`bash-step ${step.state}`}>
			<button type="button" className="bash-step-head" aria-expanded={visible} onClick={() => setSelected(visible ? null : index)}>
				<span className="bash-step-index">{index + 1}</span><span className="bash-step-icon">{symbol}</span>
				<strong>{step.label}</strong><code title={step.command}>{step.command}</code>
				<span className="bash-step-count">{step.state === "no-match" ? executionText("bashNoMatch") : step.state === "skipped" ? executionText("bashSkipped") : step.state === "failed" ? run.exitCode !== undefined ? `exit ${run.exitCode}` : executionText("bashFailed") : step.state === "running" ? executionText("running") : lineCount(step.lineCount)}</span>
				<FiChevronRight className={visible ? "open" : ""} />
			</button>
			{visible && <div className={`bash-step-detail ${wrap ? "wrap" : ""}`}><div className="bash-step-command">$ {step.command}</div><pre>{step.output ? step.output.split("\n").map((line, lineIndex, lines) => <span key={lineIndex} className={isLikelyErrorLine(line) ? "error" : ""}>{line}{lineIndex < lines.length - 1 ? "\n" : ""}</span>) : executionText(step.state === "no-match" ? "bashNoMatch" : "waitingOutput")}</pre></div>}
		</div>;
	})}</div>;
}

function BashFailure({ diagnostics, output, wrap }: { diagnostics: ReturnType<typeof parseBashDiagnostics>; output: string; wrap: boolean }) {
	const t = useT();
	const [raw, setRaw] = useState(false);
	return <div className="bash-failure">
		<div className="bash-failure-list">{diagnostics.map((item, index) => <div key={`${item.path}:${item.line}:${index}`} className="bash-failure-line"><button type="button" onClick={() => window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", { detail: item }))}>{item.path}:{item.line}{item.column ? `:${item.column}` : ""}</button><span>{item.message}</span></div>)}</div>
		<button type="button" className="bash-failure-toggle" onClick={() => setRaw((value) => !value)}>{raw ? t("collapseCode") : t("bashShowRaw")}</button>
		{raw && <pre className={wrap ? "wrap" : ""}>{output}</pre>}
	</div>;
}

function BashOutput({ output, wrap, cwd, searchOutput, command }: { output: string; wrap: boolean; cwd: string; searchOutput: "standalone" | "mixed" | "none"; command: string }) {
	const t = useT();
	const [all, setAll] = useState(false);
	const scroller = useRef<HTMLDivElement>(null);
	const [overflow, setOverflow] = useState(false);
	useEffect(() => {
		const node = scroller.current;
		if (!node) return;
		const update = () => setOverflow(!wrap && node.scrollWidth - node.clientWidth - node.scrollLeft > 1);
		const observer = new ResizeObserver(update);
		observer.observe(node); node.addEventListener("scroll", update); update();
		return () => { observer.disconnect(); node.removeEventListener("scroll", update); };
	}, [output, all, wrap]);
	const lines = output.replace(/\r\n/g, "\n").split("\n");
	if (lines.at(-1) === "") lines.pop();
	const gitSummary = gitStatusSummary(command, lines);
	const visible = gitSummary && !all && lines.length > 6 ? [0, 1, 2, lines.length - 3, lines.length - 2, lines.length - 1] : selectVisibleOutputLines(lines, all);
	const errorCount = lines.filter(isLikelyErrorLine).length;
	return <div className="bash-output">
		{gitSummary ? <div className="bash-output-label bash-git-summary"><span>git status · {executionText("bashStatusFiles", { n: gitSummary.files })}</span>{gitSummary.added > 0 && <span className="git-added">· {executionText("bashStatusAdded", { n: gitSummary.added })}</span>}{gitSummary.modified > 0 && <span className="git-modified">· {executionText("bashStatusModified", { n: gitSummary.modified })}</span>}{gitSummary.deleted > 0 && <span className="git-deleted">· {executionText("bashStatusDeleted", { n: gitSummary.deleted })}</span>}{gitSummary.conflicts > 0 && <span className="git-deleted">· {executionText("bashStatusConflicts", { n: gitSummary.conflicts })}</span>}</div> : <div className="bash-output-label"><span>{executionText("output")} · {lineCount(lines.length)}{errorCount > 0 ? ` · ${executionText("bashLikelyErrorLines", { n: errorCount })}` : ""}</span>{cwd && <span title={cwd}>{executionText("toolRelativeTo", { path: cwd })}</span>}</div>}
		<div ref={scroller} className={`bash-output-lines ${wrap ? "wrap" : ""} ${overflow ? "has-overflow" : ""}`}>{visible.map((index, position) => {
			const raw = lines[index];
			const { number, prefix, text } = numberedOutputLine(raw, index, searchOutput === "mixed" ? "mixed" : searchOutput === "standalone");
			const git = gitSummary && gitStatusLine(raw);
			const skipped = position > 0 ? index - visible[position - 1] - 1 : 0;
			return <Fragment key={index}>
				{skipped > 0 && <button type="button" className="bash-output-gap bash-output-gap-button" onClick={() => setAll(true)}>
					⋯ {t("toolMoreLines", { n: skipped })}
				</button>}
				<div className={"bash-output-line" + (isLikelyErrorLine(raw) ? " error" : "")}>
					{prefix === undefined && <span className="bash-line-number" aria-hidden="true">{number}</span>}
					<span className="bash-output-raw">
						{prefix !== undefined && <>{prefix}<span className="bash-line-number">{number}</span>:</>}
						{git && <span className={"bash-git-status git-" + git.kind}>{raw.slice(0, 3)}</span>}
						<span className="bash-line-text">{git ? git.path : text}</span>
					</span>
				</div>
			</Fragment>;
		})}</div>
		{all && <button type="button" className="bash-output-more" onClick={() => setAll(false)}>{t("collapseCode")}</button>}
	</div>;
}
