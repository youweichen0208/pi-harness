import { useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { FiDownload, FiMaximize2, FiX } from "react-icons/fi";
import type { UiToolCallBlock, UiToolDetails } from "../types";
import { useT } from "../i18n";
import { toolArguments } from "../tool-results";
import { field, readSkill, readTarget, operation, type ToolFile } from "../tool-presentation";
import { chatToolState, type ToolView } from "../chat-tool-state";
import { WorkspacePathContext } from "../workspace-context";
import { clampDiffPreview, EDIT_WRITE_PREVIEW_LINES } from "../edit-write-presentation";
import { highlightLine, highlightLines, langFromPath } from "../hljs-lite";
import { dedentReadPreview, readIndentColumns, splitFrontmatter } from "../read-presentation";
import { bashTaskCommand } from "../bash-steps";
import { CommandOutput, LiveCommandOutput } from "./CommandOutput";
import { Markdown } from "./Markdown";
import { SkillReadPreview } from "./SkillReadPreview";
import { BrowserSnapshotCard } from "./BrowserSnapshotCard";
import { CopyButton } from "./copy-button";
import { downloadTextOutput, ToolOutputDownload } from "./ToolOutputDownload";
import { ChangeDiff } from "./ChangeDiff";
import { ChangeCounts } from "./ChangeSummaryCard";
import { FileName, openToolFile } from "./ChatFile";

function ToolArguments({ text }: { text: string }) {
	const t = useT();
	let entries: [string, unknown][] | undefined;
	try {
		const value: unknown = JSON.parse(text);
		if (value && typeof value === "object" && !Array.isArray(value)) {
			const fields = Object.entries(value);
			if (fields.length > 0 && fields.length <= 8 && fields.every(([, v]) => v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 160))) entries = fields;
		}
	} catch { /* Streaming/incomplete arguments remain available verbatim. */ }
	return <div className="toolcall-parameters">
		<div className="execution-parameter-title">{t("toolParameters")}<CopyButton text={text} description={t("copyArgs")} /></div>
		{entries ? <dl>{entries.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value === null ? "null" : String(value)}</dd></div>)}</dl> : <pre>{text}</pre>}
	</div>;
}

function MoreLines({ remaining, expanded, toggle }: { remaining: number; expanded: boolean; toggle: () => void }) {
	const t = useT();
	if (remaining <= 0) return null;
	return <button type="button" aria-expanded={expanded} className="execution-more" onClick={toggle}>
		{expanded ? t("collapseCode") : t("expandRemainingLines", { n: remaining })}
	</button>;
}

function FileDetail({ file, applied, full, output }: { file: ToolFile; applied: boolean; full: boolean; output: string }) {
	const t = useT();
	const [gaps, setGaps] = useState(new Set<string>());
	const [expanded, setExpanded] = useState(false);
	const preview = full ? file.lines : clampDiffPreview(file.lines);
	const failed = file.error !== undefined;
	return <section className="execution-file" data-error={failed || undefined}>
		<header>
			<span>{failed ? t("editAttempt") : file.unchanged ? t("toolUnchangedLabel") : applied && !file.preview ? operation(file) : t("toolPreview")}</span>
			<button type="button" disabled={file.op === "delete" && applied} onClick={() => openToolFile(file.path, file.firstChangedLine)}>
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
	view: ToolView;
	files: ToolFile[];
	conversationId?: string;
	reveal?: boolean;
	feedback?: string;
}

export function ToolDetails({ block, view, files, conversationId, reveal, feedback }: DetailsProps) {
	const t = useT();
	const cwd = useContext(WorkspacePathContext);
	const [raw, setRaw] = useState(false);
	const task = block.name === "bash_task";
	const bash = block.name === "bash" || task || block.name === "remote_command";
	const [wrap, setWrap] = useState(!bash);
	const [expanded, setExpanded] = useState(false);
	const [reader, setZoomed] = useState(false);
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => { if (reader) dialog.current?.showModal(); }, [reader]);
	const { result } = view;
	const state = chatToolState(view);
	const failed = state === "failed";
	const args = useMemo(() => toolArguments(block.argumentsText), [block.argumentsText]);
	const target = readTarget(args);
	const skill = readSkill(block, target.path);
	const details = result?.details as UiToolDetails | undefined;
	const output = result ? result.content.map(b => b.type === "text" ? b.text : "").join("") : view.liveOutput ?? "";
	const images = result?.content.flatMap(b => b.type === "image" && typeof b.dataUrl === "string" ? [b.dataUrl] : []) ?? [];
	const truncated = result?.content.some(part => part.type === "text" && part.truncated) || !!details?.truncation;
	const nested = result?.nestedCalls ?? view.nestedCalls;
	const liveCommand = bash && !result && (state === "running" || state === "finished");
	const read = block.name === "read";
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
	const lines = preview.replace(/\n$/, "").split("\n");
	const hasArguments = block.argumentsText && block.argumentsText !== "{}";
	const extra = Object.entries(args).filter(([key]) => {
		if (task && ["action", "id", "cursor"].includes(key)) return false;
		if (key === "command" && bash || key === "content" && write || (key === "code" || key === "script") && code) return false;
		if ((read || write) && (key === "path" || key === "file_path")) return false;
		return true;
	});
	const zoomTitle = t(skill ? "skillOpenReader" : "zoomCode");

	// Keep the inline panel mounted so a modal cannot reflow the transcript,
	// discard nested disclosures or lose the button to restore focus to.
	function panel(zoomed: boolean) {
		const full = !!reveal || zoomed;
		const limited = !bash && (!skill || failed) && lines.length > EDIT_WRITE_PREVIEW_LINES && !full;
		const visible = limited && !expanded ? lines.slice(0, EDIT_WRITE_PREVIEW_LINES).join("\n") : preview;
		const frontmatter = markdown && !skill && !raw && !reveal ? splitFrontmatter(visible) : undefined;
		return <div className="execution-details" data-wrap={wrap}>
			<header className="execution-controls">
				<strong>{skill?.name ?? block.name}</strong>
				{markdown && !reveal && <button type="button" className="execution-source" aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? t("showMarkdownPreview") : t("readRaw")}</button>}
				{!imageOnly && (!markdown || raw || reveal) && <button type="button" className="execution-wrap" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>{t("toolWrap")}</button>}
				{!imageOnly && <CopyButton text={output} description={t(failed ? "bashCopyError" : skill ? "skillCopyContent" : "bashCopyOutput")} />}
				{!imageOnly && (result?.toolOutputUrl ? <ToolOutputDownload url={result.toolOutputUrl} compact iconOnly /> : !!result && !!output && !truncated &&
					<button type="button" aria-label={t("toolOutputDownload")} title={t("toolOutputDownload")} onClick={() => downloadTextOutput(output, !!json)}><FiDownload /></button>)}
				{zoomed ? <button type="button" aria-label={t("closeZoom")} onClick={() => dialog.current?.close()}><FiX /></button> :
					<button type="button" className="execution-zoom" title={zoomTitle} aria-label={zoomTitle} onClick={() => setZoomed(true)}><FiMaximize2 /></button>}
			</header>
			{code && <div className="execution-input">
				<CodePreview source={code} language={lang} limit={full ? undefined : EDIT_WRITE_PREVIEW_LINES} />
				<CopyButton text={code} description={bash ? t("bashCopyCommand") : t("copy")} />
			</div>}
			{write && !code && files.length > 0 && <p className="trunc-note">{t("emptyFile")}</p>}
			{hasArguments && (reveal ? <pre>{block.argumentsText}</pre> : !code && !files.length && !read ? <ToolArguments text={block.argumentsText!} /> :
				(extra.length > 0 || !Object.keys(args).length) && <details className="execution-args">
					<summary>{t("toolParameters")}</summary>
					<CopyButton text={block.argumentsText!} description={t("copyArgs")} />
					<pre>{extra.length ? JSON.stringify(Object.fromEntries(extra), null, 2) : block.argumentsText}</pre>
				</details>)}
			{block.argumentsTruncated && <p className="trunc-note">{t("truncated")}</p>}
			{files.map((file, i) => <FileDetail key={file.path + ":" + i} file={file} applied={!!result} full={full} output={output} />)}
			{nested && <details className="tool-nested-calls" open>
				<summary>{t("nestedToolCalls", { n: nested.calls.length })}</summary>
				{nested.calls.map(call => <details key={call.id} className="tool-nested-call">
					<summary><code>{call.name}</code>{call.status === "error" && <span className="execution-error">{t("error")}</span>}</summary>
					{call.argumentsText && <pre>{call.argumentsText}</pre>}
					{call.error && <pre className="execution-error">{call.error}</pre>}
				</details>)}
				{result && !nested.complete && <p>{t("nestedToolCallsIncomplete")}</p>}
			</details>}
			<div className="execution-output" data-msg-id={zoomed ? undefined : result?.id} data-failed={failed || undefined}>
				{failed && json?.error && <div className="execution-error">{json.error}</div>}
				{liveCommand && !full ? <LiveCommandOutput text={output} wrap={wrap} feedback={feedback} /> :
				output && !imageOnly && (reveal ? <pre>{output}</pre> : bash ?
					<CommandOutput args={block.argumentsText} command={code} output={output} cwd={cwd} wrap={wrap} failed={failed}
						done={!!result || state === "finished"} exitCode={details?.exitCode ?? view.status?.exitCode} full={zoomed} />
					: skill && !failed ? <SkillReadPreview path={skill.path} source={output} raw={raw} full={full} />
					: block.name === "embedded_browser" && args.action === "read" && !failed && !zoomed ?
						<BrowserSnapshotCard raw={output} truncated={truncated} downloadUrl={result?.toolOutputUrl} conversationId={conversationId} />
					: frontmatter ? <div className="execution-markdown">
						{frontmatter.fields.length > 0 && <dl className="toolcall-frontmatter">{frontmatter.fields.map(({ name, value }, i) => <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
						<Markdown text={frontmatter.body} />
					</div>
					: read && !failed ? <CodePreview source={dedentReadPreview(visible)} language={langFromPath(target.path)} start={target.start} />
					: json ? <pre className="hljs" dangerouslySetInnerHTML={{ __html: highlightLine(visible, "json") }} />
					: <pre>{visible}</pre>)}
				{limited && <button type="button" aria-expanded={expanded} className="execution-more" onClick={() => setExpanded(!expanded)}>{expanded ? t("collapseCode") : t("expandAllLines", { n: lines.length })}</button>}
				{!imageOnly && !output && result?.toolOutputUrl && <span>{t("toolOutputFileOnly")}</span>}
				{truncated && <p className="trunc-note">{t("toolOutputTruncated")}</p>}
				{images.map((url, i) => <figure key={i} className="execution-image">
					<a href={url} target="_blank" rel="noreferrer"><img src={url} alt={target.path || t("toolResultImage")} loading="lazy" /></a>
					<a href={url} download={imageDownload(url, i, read ? target.path : "")}>{t("downloadImage")}</a>
				</figure>)}
			</div>
		</div>;
	}
	return <>{panel(false)}{reader && <dialog ref={dialog} className="execution-reader" aria-label={block.name}
		onClose={() => setZoomed(false)}>{panel(true)}</dialog>}</>;
}
