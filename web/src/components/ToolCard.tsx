import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FiCode, FiDownload, FiEye, FiMaximize2, FiX } from "react-icons/fi";
import { CommandReader, type CommandSource } from "./CommandReader";
import { CopyButton } from "./copy-button";
import { downloadTextOutput, ToolOutputDownload } from "./ToolOutputDownload";
import { EDIT_WRITE_PREVIEW_LINES } from "../edit-write-presentation";
import { executionText, useT } from "../i18n";
import { streamPrefix } from "../stream-markdown";
import { UiIcon, type UiIconName } from "./UiIcon";

function toolIcon(name: string): UiIconName {
	switch (name) {
		case "task": case "acp_delegate": return "fork";
		case "todo": case "todo_write": return "checklist";
		case "bash": case "bash_task": case "python": case "eval": case "remote_command": return "squareTerminal";
		case "read": return "file";
		case "write": return "squarePlus";
		case "edit": case "ast_edit": case "apply_patch": return "edit";
		case "grep": case "find": case "glob": case "ast_grep": case "search": case "web_search": return "search";
		case "embedded_browser": return "compass";
		default: return name.startsWith("mcp") ? "plug" : "tool";
	}
}

interface CardView {
	zoomed: boolean;
	raw: boolean;
	wrap: boolean;
	closeReader: () => void;
}

interface CardProps {
	name: string;
	title?: string;
	icon?: UiIconName;
	count?: number;
	output?: string;
	copyLabel?: string;
	download?: "json" | "text";
	outputUrl?: string;
	zoomTitle?: string;
	markdown?: boolean;
	imageOnly?: boolean;
	defaultWrap?: boolean;
	commandSource?: CommandSource;
	children: ReactNode | ((view: CardView) => ReactNode);
}

/** Saved commands and background jobs can contain very long unbroken lines.
 * Bound the inline view only. Search, the reader, copy and download use the source. */
export function ToolText({ text, full }: { text: string; full: boolean }) {
	const t = useT();
	const [expanded, setExpanded] = useState(false);
	if (full) return <pre>{text}</pre>;
	const prefix = streamPrefix(text, 1200);
	const lines = prefix.replace(/\n$/, "").split("\n");
	const preview = lines.length > EDIT_WRITE_PREVIEW_LINES ? lines.slice(0, EDIT_WRITE_PREVIEW_LINES).join("\n") : prefix;
	return <>
		<pre>{expanded ? text : preview}</pre>
		{preview !== text && <button type="button" className="execution-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
			{expanded ? t("collapseCode") : prefix !== text ? t("expandCode") : t("expandAllLines", { n: lines.length })}
		</button>}
	</>;
}

/** The same title bar and fullscreen reader serve live calls and saved outputs.
 * Leave the inline card mounted so opening the reader preserves its scroll and disclosures. */
export function ToolCard({ name, title, icon, count, output, copyLabel, download, outputUrl, zoomTitle,
	markdown, imageOnly, defaultWrap = true, commandSource, children }: CardProps) {
	const t = useT();
	const [raw, setRaw] = useState(false);
	const [wrap, setWrap] = useState(defaultWrap);
	const [reader, setReader] = useState(false);
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => { if (reader) dialog.current?.showModal(); }, [reader]);
	const closeReader = () => dialog.current?.close();
	const label = title || (name === "task" ? executionText("toolAssignments") : name);
	const sourceTitle = t(raw ? "showMarkdownPreview" : "readRaw");
	const zoom = zoomTitle ?? t("zoomCode");
	function panel(zoomed: boolean) {
		return <div className="execution-details" data-wrap={wrap}>
			<header className="execution-controls">
				<span className="tool-heading" title={label === name ? name : label + " · " + name}>
					<UiIcon name={icon ?? toolIcon(name)} /><strong>{label}</strong>
					{count !== undefined && <small>{count}</small>}
				</span>
				{markdown && <button type="button" className="execution-source" aria-label={sourceTitle} title={sourceTitle}
					aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? <FiEye /> : <FiCode />}</button>}
				{!imageOnly && (!markdown || raw) && <button type="button" className="execution-wrap" aria-label={t("toolWrap")}
					title={t("toolWrap")} aria-pressed={wrap} onClick={() => setWrap(!wrap)}><UiIcon name="wrap" /></button>}
				{!imageOnly && output && <CopyButton text={output} description={copyLabel ?? t("bashCopyOutput")} />}
				{!imageOnly && (outputUrl ? <ToolOutputDownload url={outputUrl} compact iconOnly /> : !!output && download &&
					<button type="button" aria-label={t("toolOutputDownload")} title={t("toolOutputDownload")} onClick={() => downloadTextOutput(output, download === "json")}><FiDownload /></button>)}
				{zoomed ? <button type="button" title={t("closeZoom")} aria-label={t("closeZoom")} onClick={closeReader}><FiX /></button> :
					<button type="button" className="execution-zoom" title={zoom} aria-label={zoom} onClick={() => setReader(true)}><FiMaximize2 />{commandSource?.job && zoom}</button>}
			</header>
			{typeof children === "function" ? children({ zoomed, raw, wrap, closeReader }) : children}
		</div>;
	}
	return <>{panel(false)}{reader && (commandSource ? <CommandReader key={commandSource.job?.outputUrl ?? outputUrl} source={commandSource}
		output={output} downloadUrl={outputUrl} close={() => setReader(false)} /> : <dialog ref={dialog} className="execution-reader" aria-label={name}
		onClose={() => setReader(false)}>{panel(true)}</dialog>)}</>;
}
