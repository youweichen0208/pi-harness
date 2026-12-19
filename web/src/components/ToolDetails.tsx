import { useContext, useMemo, useState, type CSSProperties } from "react";
import { FiChevronRight } from "react-icons/fi";
import type { UiToolCallBlock, UiToolDetails } from "../types";
import { executionText, useT } from "../i18n";
import { field, readSkill, readTarget, operation, type ToolFile } from "../tool-presentation";
import { chatToolState, type ToolView } from "../chat-tool-state";
import { WorkspacePathContext } from "../workspace-context";
import { clampDiffPreview, EDIT_WRITE_PREVIEW_LINES } from "../edit-write-presentation";
import { highlightLine, highlightLines, langFromPath } from "../hljs-lite";
import { dedentReadPreview, readIndentColumns, splitFrontmatter } from "../read-presentation";
import { toolArguments } from "../tool-results";
import { bashTaskCommand } from "../bash-steps";
import { CommandHeading } from "./CommandReader";
import { CommandOutput, LiveCommandOutput } from "./CommandOutput";
import { Markdown } from "./Markdown";
import { SkillReadPreview } from "./SkillReadPreview";
import { BrowserSnapshotCard } from "./BrowserSnapshotCard";
import { CopyButton } from "./copy-button";
import { ChangeDiff } from "./ChangeDiff";
import { ChangeCounts } from "./ChangeSummaryCard";
import { FileName, openToolFile } from "./ChatFile";
import { ToolCard, ToolText } from "./ToolCard";
import { JsonOutput, RawParameters, ToolParameters } from "./ToolParameters";
import { TaskList } from "./TaskAssignments";
import { ToolSteps } from "./StepProgress";
import { requestedSteps, type TaskAssignments } from "../task-presentation";

function MoreLines({ remaining, expanded, toggle }: { remaining: number; expanded: boolean; toggle: () => void }) {
	const t = useT();
	if (remaining <= 0) return null;
	return <button type="button" aria-expanded={expanded} className="execution-more" onClick={toggle}>
		{expanded ? t("collapseCode") : t("expandRemainingLines", { n: remaining })}
	</button>;
}

function FileDetail({ file, applied, full, output }: { file: ToolFile; applied: boolean; full: boolean; output: string }) {
	const [gaps, setGaps] = useState(new Set<string>());
	const [expanded, setExpanded] = useState(false);
	const preview = full ? file.lines : clampDiffPreview(file.lines);
	const failed = file.error !== undefined;
	return <section className="execution-file" data-error={failed || undefined}>
		<header>
			<span>{failed ? executionText("editAttempt") : file.unchanged ? executionText("toolUnchangedLabel") : applied && !file.preview ? operation(file) : executionText("toolPreview")}</span>
			<button type="button" disabled={file.path.startsWith("local://") || file.op === "delete" && applied} onClick={() => openToolFile(file.path, file.firstChangedLine)}>
				<FileName file={file} />
			</button>
			<ChangeCounts files={[file]} />
		</header>
		{file.error && file.error.trim() !== output.trim() && <pre className="execution-error">{file.error}</pre>}
		{file.lines.length > 0 && <ChangeDiff file={expanded ? file : { ...file, lines: preview }} gaps={gaps}
			expandGap={id => setGaps(old => new Set(old).add(id))} />}
		<MoreLines remaining={file.lines.length - preview.length} expanded={expanded} toggle={() => setExpanded(!expanded)} />
	</section>;
}

function CodePreview({ source, language, start = 1, limit }: { source: string; language: string | null; start?: number; limit?: number }) {
	const [expanded, setExpanded] = useState(false);
	const lines = source.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
	const visible = !expanded && limit ? lines.slice(0, limit) : lines;
	return <><div className="execution-code">
		{highlightLines(visible.join("\n"), language).map((html, i) =>
			<div className="read-code-line" key={i}>
				<span className="read-code-num" aria-hidden="true">{start + i}</span>
				<code className="hljs" style={{ "--read-indent": readIndentColumns(lines[i] ?? "") + "ch" } as CSSProperties} dangerouslySetInnerHTML={{ __html: html || " " }} />
			</div>)}
	</div>
	{limit && <MoreLines remaining={lines.length - limit} expanded={expanded} toggle={() => setExpanded(!expanded)} />}</>;
}

function jsonPreview(text: string) {
	if (!/^\s*[\[{]/.test(text) || /\b\d{16,}\b/.test(text)) return;
	try {
		const value = JSON.parse(text);
		return {
			value,
			text: JSON.stringify(value, null, 2),
			error: field(value.error, value.error?.message, value.message),
		};
	} catch { /* Incomplete JSON is plain text. */ }
}

function imageDownload(url: string, index: number, path: string) {
	const extension = /^data:image\/(png|jpe?g|webp|gif|avif);/i.exec(url)?.[1]?.toLowerCase() ?? "png";
	const filename = path.split(/[\\/]/).at(-1);
	return !index && filename && /\.(png|jpe?g|webp|gif|avif)$/i.test(filename) ? filename : "generated-" + (index + 1) + "." + extension;
}

interface DetailsProps {
	block: UiToolCallBlock;
	args: Record<string, unknown>;
	view: ToolView;
	files: ToolFile[];
	tasks?: TaskAssignments;
	disclosureId: string;
	conversationId?: string;
	reveal?: boolean;
	feedback?: string;
}

export function ToolDetails({ block, args, view, files, tasks, disclosureId, conversationId, reveal, feedback }: DetailsProps) {
	const t = useT();
	const cwd = useContext(WorkspacePathContext);
	const task = block.name === "bash_task";
	const bash = block.name === "bash" || task || block.name === "remote_command" || block.name === "task_output";
	const [expanded, setExpanded] = useState(false);
	const { result } = view;
	const job = task ? (view.jobs ?? result?.jobs)?.find(j => j.type === "bash_task" && j.outputUrl) : undefined;
	const state = chatToolState(view);
	const failed = state === "failed";
	const todo = block.name === "todo" || block.name === "todo_write";
	const steps = useMemo(() => todo ? result?.todos ?? requestedSteps(args.phases) : undefined, [todo, result?.todos, args]);
	const target = readTarget(args);
	const skill = readSkill(block, target.path);
	const details = result?.details as UiToolDetails | undefined;
	const resultText = result ? result.content.map(b => b.type === "text" ? b.text : "").join("") : view.liveOutput ?? "";
	// task_output records a snapshot inside a JSON envelope. Never replace
	// that historical sample with a later fetch of the running job.
	const report = block.name === "task_output" ? result?.jobs?.find(j => j.type === "bash_task" && j.id === args.id) : undefined;
	const recorded = report && !reveal ? toolArguments(resultText) : undefined;
	const sample = recorded && recorded.id === report?.id ? recorded : undefined;
	const output = typeof sample?.output === "string" ? sample.output : resultText;
	const images = result?.content.flatMap(b => b.type === "image" && typeof b.dataUrl === "string" ? [b.dataUrl] : []) ?? [];
	const truncated = report?.truncated || result?.content.some(part => part.type === "text" && part.truncated) || !!details?.truncation;
	const nested = result?.nestedCalls ?? view.nestedCalls;
	const liveCommand = bash && !result && (state === "running" || state === "finished");
	const read = block.name === "read";
	const snapshot = block.name === "embedded_browser" && args.action === "read" && !failed;
	const markdown = (skill || read && /\.(md|markdown)$/i.test(target.path)) && !failed;
	// Keep actual captions, errors and OCR, omitting just the model's
	// dimension hint when the image itself is already available to view.
	const imageOnly = read && images.length > 0 && !failed && !reveal && !truncated &&
		(!output.trim() || /^Read image file \[image\/[\w.+-]+\](?:\s*\[Image: original [^\]]+\])?$/i.test(output.trim()));
	const write = block.name === "write" && typeof args.content === "string";
	const code = task ? bashTaskCommand(block.argumentsText) : bash ? field(args.command, args.script) : write ? String(args.content) : field(args.code, args.script);
	const lang = block.name === "write" ? langFromPath(target.path) : block.name === "python" ? "python" : bash ? "bash" : "javascript";
	const json = useMemo(() => read || bash || reveal ? undefined : jsonPreview(output), [read, bash, reveal, output]);
	const preview = json?.text ?? output;
	const linePreview = !!json || read && !failed && !skill;
	const lines = useMemo(() => linePreview ? preview.replace(/\n$/, "").split("\n") : [], [linePreview, preview]);
	const hasArguments = block.argumentsText && block.argumentsText !== "{}";
	const extra = Object.entries(args).filter(([key]) => {
		if (task && ["action", "id", "cursor"].includes(key)) return false;
		if (key === "command" && bash || key === "content" && write || (key === "code" || key === "script") && code) return false;
		if ((read || write) && (key === "path" || key === "file_path")) return false;
		return true;
	});
	const commandSource = bash ? {
		command: code, live: liveCommand, job, background: !!report, exitCode: report?.exitCode ?? details?.exitCode ?? view.status?.exitCode,
		truncated: report?.truncated || (result?.toolOutputUrl ? !!details?.truncation : truncated),
	} : undefined;
	const zoomTitle = t(commandSource ? "viewCommandLog" : skill ? "skillOpenReader" : "zoomCode");
	// A child can fail after a successful launch. Keep the failing row visible,
	// without turning Pi's original job instructions into an error report.
	const launch = tasks && !result?.isError && !details?.isError && tasks.rows.some(row => row.job) &&
		/^Spawned\s+\d+\s+background agents?\b/i.test(output);
	const compact = !!code || !!files.length || read || snapshot;
	const title = skill?.name || (read ? target.path : todo ? executionText("piTodos") : snapshot ? executionText("browserActionSnapshot") : "");

	return <ToolCard name={block.name} title={title}
		icon={skill ? "puzzle" : imageOnly ? "image" : undefined} count={tasks?.rows.length}
		output={output} outputUrl={result?.toolOutputUrl} download={result && !truncated ? json ? "json" : "text" : undefined}
		copyLabel={t(failed && !launch ? "bashCopyError" : skill ? "skillCopyContent" : snapshot && !truncated ? "snapCopyRaw" : "bashCopyOutput")} zoomTitle={zoomTitle}
		commandSource={commandSource}
		markdown={!!markdown && !reveal} imageOnly={imageOnly} defaultWrap={!bash}>
		{({ zoomed, raw, wrap, closeReader }) => {
			const full = !!reveal || zoomed;
			const limited = lines.length > EDIT_WRITE_PREVIEW_LINES && !full;
			const visible = limited && !expanded ? lines.slice(0, EDIT_WRITE_PREVIEW_LINES).join("\n") : preview;
			const frontmatter = markdown && !skill && !raw && !reveal ? splitFrontmatter(visible) : undefined;
			const more = limited && !launch && <button type="button" aria-expanded={expanded} className="execution-more" onClick={() => setExpanded(!expanded)}>
				{expanded ? t("collapseCode") : t("expandAllLines", { n: lines.length })}
			</button>;
			return <>
				{code && (bash && !full && !code.includes("\n") ? <CommandHeading command={code} /> : <div className="execution-input">
					<CodePreview source={code} language={lang} limit={full ? undefined : EDIT_WRITE_PREVIEW_LINES} />
					<CopyButton text={code} description={bash ? t("bashCopyCommand") : t("copy")} />
				</div>)}
				{write && !code && files.length > 0 && <p className="trunc-note">{t("emptyFile")}</p>}
				{tasks && <TaskList tasks={tasks} disclosureId={disclosureId} conversationId={conversationId} onNavigate={zoomed ? closeReader : undefined}
					resultId={result?.id} streaming={view.streaming} />}
				{!!steps?.length && <ToolSteps todos={steps} requested={!result?.todos} full={full} />}
				{hasArguments && (reveal ? <pre>{block.argumentsText}</pre> : tasks || steps?.length ? <RawParameters text={block.argumentsText!} /> :
					(!compact || extra.length > 0 || !Object.keys(args).length) &&
					<ToolParameters text={block.argumentsText!} fields={compact ? Object.fromEntries(extra) : args} compact={compact} />)}
				{block.argumentsTruncated && <p className="trunc-note">{t("truncated")}</p>}
				{files.map((file, i) => <FileDetail key={file.path + ":" + i} file={file} applied={!!result} full={full} output={output} />)}
				{nested && <details className="tool-nested-calls" open>
					<summary><FiChevronRight aria-hidden="true" />{executionText("nestedToolCalls", { n: nested.calls.length })}</summary>
					{nested.calls.map(call => <details key={call.id} className="tool-nested-call" open={reveal || undefined}>
						<summary><FiChevronRight aria-hidden="true" /><code>{call.name}</code>{call.status === "error" && <span className="execution-error">{executionText("error")}</span>}</summary>
						{call.argumentsText && (reveal ? <pre>{call.argumentsText}</pre> : <ToolParameters text={call.argumentsText} />)}
						{call.error && <pre className="execution-error">{call.error}</pre>}
					</details>)}
					{result && !nested.complete && <p>{executionText("nestedToolCallsIncomplete")}</p>}
				</details>}
				<div className="execution-output" data-msg-id={zoomed ? undefined : result?.id} data-failed={failed && !launch || undefined}>
					{failed && json?.error && <div className="execution-error">{json.error}</div>}
					{liveCommand && !full ? <LiveCommandOutput text={output} wrap={wrap} feedback={feedback} /> :
					output && !imageOnly && (reveal ? <pre>{output}</pre> : launch ? <details className="tool-launch">
						<summary><FiChevronRight aria-hidden="true" />{executionText("toolLaunchOutput")}</summary>
						<pre>{output}</pre>
					</details> : bash ?
						<CommandOutput args={block.argumentsText} command={code} output={output} cwd={cwd} wrap={wrap} failed={failed}
							done={!!result || state === "finished"} exitCode={details?.exitCode ?? view.status?.exitCode} />
						: skill && !failed ? <SkillReadPreview path={skill.path} source={output} raw={raw} full={full} />
						: snapshot ? <BrowserSnapshotCard raw={output} full={full} truncated={truncated} conversationId={conversationId} />
						: frontmatter ? <div className="execution-markdown">
							{frontmatter.fields.length > 0 && <dl className="toolcall-frontmatter">{frontmatter.fields.map(({ name, value }, i) => <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
							<Markdown text={frontmatter.body} />
						</div>
						: read && !failed ? <CodePreview source={dedentReadPreview(visible)} language={langFromPath(target.path)} start={target.start} />
						: json ? <JsonOutput values={json.value} fieldsFirst={!failed && (block.name.startsWith("mcp") || output.length > 4096)}>
							<pre className="hljs" dangerouslySetInnerHTML={{ __html: highlightLine(visible, "json") }} />{more}
						</JsonOutput>
						: <ToolText text={output} full={full} />)}
					{!json && !snapshot && more}
					{!imageOnly && !output && result?.toolOutputUrl && <span>{t("toolOutputFileOnly")}</span>}
					{typeof sample?.note === "string" && <p className="trunc-note">{sample.note}</p>}
					{truncated && <p className="trunc-note">{t("toolOutputTruncated")}</p>}
					{details?.fullOutputError && <p className="trunc-note" role="status">{t("fullOutputSaveFailed")} · {details.fullOutputError}</p>}
					{images.map((url, i) => <figure key={i} className="execution-image">
						<a href={url} target="_blank" rel="noreferrer"><img src={url} alt={target.path || t("toolResultImage")} loading="lazy" /></a>
						<a href={url} download={imageDownload(url, i, read ? target.path : "")}>{t("downloadImage")}</a>
					</figure>)}
				</div>
			</>;
		}}
	</ToolCard>;
}
