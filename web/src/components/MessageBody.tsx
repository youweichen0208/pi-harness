import { useContext, useMemo } from "react";
import { FiChevronDown, FiChevronRight } from "react-icons/fi";
import { executionText, useT } from "../i18n";
import { parseReplySegments } from "../question-cards";
import { splitLeakedThinking } from "../leaked-thinking";
import type { UnexecutedToolText } from "../tool-text";
import { preserveUserTree } from "../user-message-presentation";
import { jobLabels, jobTitle } from "../activity-history";
import { durationText } from "../tool-presentation";
import { compactCommandLabel } from "../bash-presentation";
import { MessageAudio } from "./MessageAudio";
import type { UiAudioBlock, UiContentBlock, UiTextBlock, UiMessage, PromptAttachment } from "../types";
import { Markdown, ReplyDocument } from "./Markdown";
import { StreamMarkdown } from "./StreamMarkdown";
import { useStreamText } from "./use-stream-text";
import { QuestionCards } from "./QuestionCards";
import { CopyButton } from "./copy-button";
import { ToolCard, ToolText } from "./ToolCard";
import { ToolParameters } from "./ToolParameters";
import { UiIcon } from "./UiIcon";
import { SearchReveal, useDisclosure } from "./ChatDisclosure";

export function asText(block: UiContentBlock): UiTextBlock | null {
	return block.type === "text" &&
		typeof (block as UiTextBlock).text === "string"
		? (block as UiTextBlock)
		: null;
}

function AssistantReply({ text, live, immediate, answerKey, conversationId }: {
	text: string; live?: boolean; immediate?: boolean; answerKey?: string; conversationId?: string;
}) {
	const shown = useStreamText(text, !!live, immediate);
	if (live || shown !== text) return <StreamMarkdown text={shown} />;
	return <ReplyMarkdown text={text} answerKey={answerKey} conversationId={conversationId} />;
}

function ReplyMarkdown({ text, answerKey, conversationId }: { text: string; answerKey?: string; conversationId?: string }) {
	const segments = useMemo(() => parseReplySegments(text), [text]);
	if (segments.length === 1 && segments[0].kind === "markdown") return <Markdown text={text} />;
	return <>{segments.map((segment, index) => segment.kind === "markdown"
		? <Markdown key={index} text={segment.text} />
		: <QuestionCards key={index} questions={segment.questions} answerKey={answerKey} conversationId={conversationId} />)}</>;
}

/** Collapsible card for an attached file (customType "file"). */
export function AttachmentCard({ message }: { message: UiMessage }) {
	const t = useT();
	const [open, toggle] = useDisclosure("attachment:" + message.id, false, useContext(SearchReveal) === message.id);
	const details = (message.details ?? {}) as {
		editorSnapshot?: PromptAttachment["editorSnapshot"];
		name?: string;
		path?: string;
		mode?: "inline" | "reference" | "lines" | "image" | "bridged";
		size?: number;
		lines?: number;
		startLine?: number;
		endLine?: number;
		type?: "folder";
	};
	const name = details.name ?? details.path ?? t("attachment");
	const isFolder = details.type === "folder";
	const isReference = details.mode === "reference";
	const isBridged = details.mode === "bridged";

	const text = message.content
		.filter((b): b is { type: "text"; text: string } => b.type === "text")
		.map((b) => b.text)
		.join("\n");
	const clean = details.editorSnapshot?.text ?? stripFileWrapper(text);
	const image = message.content.find((b) => b.type === "image") as
		| { type: "image"; dataUrl?: string }
		| undefined;
	const lines = clean.split("\n").length;

	return (
		<div className={`attachcard ${isReference ? "reference" : ""}`}>
			<button
				type="button"
				className="attachcard-head"
				aria-expanded={isReference ? undefined : open} onClick={toggle}
			>
				<span className="attachcard-icon">{isFolder ? <UiIcon name="folder" /> : <UiIcon name="paperclip" />}</span>
				<span className="attachcard-name">{name}</span>
				{details.editorSnapshot && <span className="attachcard-mode">{t(details.editorSnapshot.dirty ? "currentFileDraft" : "currentFileLabel")}</span>}
				{details.path && (
					<span className="attachcard-path">{details.path}</span>
				)}
				<span
					className={`attachcard-mode ${details.mode === "lines" ? "lines" : isReference ? "ref" : isBridged ? "bridged" : "inline"}`}
				>
					{isReference
						? isFolder
							? t("folderRefShort")
							: `${t("refOnlyShort")} · ${formatSize(details.size)}`
						: isBridged
							? t("bridgedVision")
							: image
								? t("image")
								: details.mode === "lines"
									? t("inlineLinesRange", {
											start: details.startLine ?? 1,
											end: details.endLine ?? details.lines ?? 1,
										})
									: t("inlineLines", { n: details.lines ?? lines })}
				</span>
				{!isReference && (open ? <FiChevronDown /> : <FiChevronRight />)}
			</button>
			{!isReference &&
				open &&
				(isBridged ? (
					<>
						<div className="attachcard-bridgenote">{t("bridgedVisionDetail")}</div>
						{image?.dataUrl && (
							<div className="attachcard-image">
								<img src={image.dataUrl} alt={name} />
							</div>
						)}
						{clean && <pre className="attachcard-content">{clean}</pre>}
					</>
				) : image?.dataUrl ? (
					<div className="attachcard-image">
						<img src={image.dataUrl} alt={name} />
					</div>
				) : (
					<pre className="attachcard-content">{clean}</pre>
				))}
			{isReference && (
				<div className="attachcard-refnote">
					{isFolder
						? t("folderNotExpanded")
						: t("fileNotExpanded", { size: formatSize(details.size) })}
				</div>
			)}
		</div>
	);
}

function formatSize(bytes?: number): string {
	if (bytes === undefined) return "";
	if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${bytes} B`;
}

/** Strip the <file path="..."> ``` ... ``` </file> or <vision-bridge> ...
 * </vision-bridge> wrapper for display. */
function stripFileWrapper(text: string): string {
	const m = text.match(
		/^\s*<file path="[^"]*"(?:\s+lines="[^"]*")?>\s*```\s*\n?([\s\S]*?)\n?```\s*<\/file>\s*$/,
	);
	if (m) return m[1].trim();
	const vb = text.match(
		/^\s*<vision-bridge>\s*([\s\S]*?)\s*<\/vision-bridge>\s*$/,
	);
	return vb ? vb[1].trim() : text.trim();
}


export function MessageBody({ block, failedCall, user, live, immediate, answerKey, conversationId, source }: {
	block: UiContentBlock;
	failedCall?: UnexecutedToolText | null;
	user?: boolean;
	live?: boolean;
	immediate?: boolean;
	answerKey?: string;
	conversationId?: string;
	source: string;
}) {
	const t = useT();
	const reveal = useContext(SearchReveal) === source;
	const text = asText(block);
	if (text) {
		const displayText = failedCall ? failedCall.before : text.text;
		const leak = user ? null : splitLeakedThinking(displayText);
		const body = leak ? leak.visible : displayText;
		if (!body.trim() && !leak?.leaked.trim() && !failedCall && !text.truncated) return null;
		return (
			<div className="msg-text">
				{leak?.leaked && !failedCall && <details className="execution-local model-extra" open={reveal || undefined}>
					<summary title={t("leakedThinkingHint")}>{t("leakedThinking")}<FiChevronRight className="execution-chevron" /></summary>
					<div className="execution-reasoning">{leak.leaked}</div>
				</details>}
				{body && <ReplyDocument.Provider value={!user}>{user ?
					<Markdown text={preserveUserTree(body)} fileLinks /> :
					<AssistantReply text={body} live={live} immediate={immediate || reveal || !!failedCall || !!text.truncated}
						answerKey={answerKey} conversationId={conversationId} />}
				</ReplyDocument.Provider>}
				{text.truncated && <div className="trunc-note">{t("truncated")}</div>}
			</div>
		);
	}


	if (block.type === "audio") return <MessageAudio block={block as UiAudioBlock} />;
	if (block.type === "image" && typeof block.dataUrl === "string") {
		return <a className="msg-image" href={block.dataUrl} target="_blank" rel="noreferrer">
			<img src={block.dataUrl} alt={t("attachment")} loading="lazy" />
		</a>;
	}
	if (block.type === "bash" && typeof block.command === "string") {
		const command = block.command;
		const output = typeof block.output === "string" ? block.output : "";
		return <details className="execution-local" open={reveal || undefined}>
			<summary>
				<span>{block.language === "python" ? "Python" : "Ran"}</span>
				<code>{compactCommandLabel(command)}</code>
				{block.excludeFromContext === true && <span>{executionText("ompBashExcluded")}</span>}
				{typeof block.exitCode === "number" && <span data-error={!!block.exitCode}>{executionText("exitCode", { code: block.exitCode })}</span>}
				{block.cancelled === true && <span>{executionText("cancelled")}</span>}
				<FiChevronRight className="execution-chevron" />
			</summary>
			<ToolCard name={block.language === "python" ? "python" : "bash"} output={output}
				download={block.truncated ? undefined : "text"}>
				{({ zoomed }) => <>
					<div className="execution-input"><ToolText text={command} full={zoomed || reveal} /><CopyButton text={command} description={t("bashCopyCommand")} /></div>
					{typeof block.fullOutputError === "string" && <p role="status">{t("fullOutputSaveFailed")} · {block.fullOutputError}</p>}
					{output && <div className="execution-output" data-failed={!!block.exitCode || undefined}><ToolText text={output} full={zoomed || reveal} /></div>}
					{block.truncated === true && <div className="trunc-note">{t("outputTruncated")}</div>}
				</>}
			</ToolCard>
		</details>;
	}
	if (block.type === "serverTool" && typeof block.name === "string") {
		if (typeof block.preview !== "string" || !block.preview) return <span className="execution-verb">{block.name}</span>;
		return <details className="execution-local" open={reveal || undefined}>
			<summary>{block.name}<FiChevronRight className="execution-chevron" /></summary>
			<ToolCard name={block.name}>
				{reveal ? <pre>{block.preview}</pre> : <ToolParameters text={block.preview} />}
			</ToolCard>
		</details>;
	}
	return null;
}

/** A delivered job is a separate historical event. Its output can arrive
 * after the parent has already answered, or even in a later turn. */
export function BackgroundResult({ message, wrap }: { message: UiMessage; wrap?: boolean }) {
	const jobs = message.jobs!;
	const failed = jobs.some(job => job.status === "failed" || job.status === "interrupted");
	const reveal = useContext(SearchReveal) === message.id;
	const [open, toggle] = useDisclosure("delivery:" + message.id, !!wrap || failed, reveal);
	const text = message.content.map(b => asText(b)?.text ?? "").join("");
	const truncated = message.content.some(block => asText(block)?.truncated);
	const single = jobs.length === 1 ? jobs[0] : undefined;
	const label = jobs.map(jobTitle).join(", ");
	const states = [...new Set(jobs.map(job => executionText(jobLabels[job.status])))].join(" · ");
	return <div className="msg msg-custom execution execution-delivery" data-msg-id={message.id} data-role="custom">
		<div className="execution-line-head">
			<button className="execution-disclosure" type="button" onClick={toggle} aria-expanded={open}>
				<span className="execution-verb">{executionText(single ? "jobLabel" : "activityJobs")}</span>
				<span className="execution-subject" title={label}>{label}</span>
			</button>
			<span className="execution-status">{states}</span>
			{single?.durationMs !== undefined && <span className="execution-time">{durationText(single.durationMs)}</span>}
			{single?.exitCode !== undefined && <span className="execution-exit">exit {single.exitCode}</span>}
			<FiChevronRight className="execution-chevron" aria-hidden="true" />
		</div>
		{open && <ToolCard name={executionText("activityJobs")} title={label} icon="turn" output={text} download={truncated ? undefined : "text"}>
			{({ zoomed }) => <>
				<div className="execution-output" data-failed={failed || undefined}>
					{text ? <ToolText text={text} full={zoomed || reveal} /> :
						!message.content.length && <span>{executionText("traceEmpty")}</span>}
					{truncated && <p className="trunc-note">{executionText("truncated")}</p>}
				</div>
				{message.content.map((block, index) => (block.type === "image" || block.type === "audio") && <MessageBody key={index} block={block} source={message.id} />)}
			</>}
		</ToolCard>}
	</div>;
}
