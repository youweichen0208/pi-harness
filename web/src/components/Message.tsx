import { TraceCardGroup } from "./TraceCardGroup";
import { cardStage, summarizeTrace } from "../trace-groups";
import { chatToolState } from "../chat-tool-state";
import { KNOWLEDGE_TOOLS } from "../bash-groups";
import { KnowledgeGroup } from "./KnowledgeGroup";
import { appendComposerText } from "../composer-text";
import { UiIcon } from "./UiIcon";
import { DelegateNotification } from "./DelegateNotification";
import { ToolRecoveryCard, type ToolRecoveryActions } from "./ToolRecoveryCard";
import { isProcessNarration } from "../command-reading";
import { navigateSibling } from "../tree-events";
import { isValidElement, memo, useContext, useLayoutEffect, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { parseReplySegments } from "../question-cards";
import { keepsEmptyContentRow } from "../assistant-error-presentation";
import { registerQuestions } from "../question-answers";
import { AnswerSummary } from "./AnswerSummary";
import { parseAnswerSummary } from "../answer-history";
import { QuestionCards } from "./QuestionCards";
import {
	FiChevronDown,
	FiChevronRight,
	FiChevronUp,
	FiEdit3,
	FiImage,
	FiAlertCircle,
	FiX,
} from "react-icons/fi";
import type {
	PromptAttachment,
	ToolStatus,
	UiBashBlock,
	UiContentBlock,
	UiImageBlock,
	UiMessage,
	UiTextBlock,
	UiThinkingBlock,
	UiToolCallBlock,
} from "../types";

import type { LiveToolOutput } from "../live-tool-output";
import { LeakedThinkingBlock } from "./LeakedThinkingBlock";
import { Markdown, ReplyDocument, ReportConclusion } from "./Markdown";
import { StreamMarkdown } from "./StreamMarkdown";
import { SummaryFilesCard } from "./SummaryFilesCard";
import { ThinkingBlock } from "./ThinkingBlock";
import { GrepSummary, liveNestedCalls, ReadGroup, ToolCallBlock, type ToolView } from "./ToolCallBlock";
import { EditWriteCard, EditWriteGroup } from "./EditWriteCard";
import { useChatT, type Translate } from "../i18n";
import { splitLeakedThinking } from "../leaked-thinking";
import { type ToolTextIncident, unexecutedToolText } from "../tool-text";
import { parseSkillBlock, type SkillBlock } from "../skill-block";
import { isRasterImage, fileToProcessedImage } from "../image-paste";
import { splitFrontmatter } from "../read-presentation";
import { questionPreviewText } from "../question-markers";
import { preserveUserTree } from "../user-message-presentation";
import { BashGroup, latestAttemptStates } from "./BashGroup";
import { bashTaskCommand } from "../bash-steps";
import { emptyProcessStats, ProcessGroup, type ProcessStats } from "./ProcessGroup";
import { tallyRunningCommand } from "../process-stats";
import { BackgroundContext, WorkspacePathContext } from "../workspace-context";

/** 编辑重问编辑器里直接拖入/粘贴文件的上限（与服务端 MAX_UPLOAD_BYTES 一致）。 */
const MAX_EDIT_UPLOAD_BYTES = 20 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Narrowing guards. UiContentBlock is an open union (its last member is
// `{ type: string; [k: string]: unknown }`), so plain `switch` narrowing does
// not work — same pattern pi-vsc uses in shared/blocks.ts.
// ---------------------------------------------------------------------------

export function asText(block: UiContentBlock): UiTextBlock | null {
	return block.type === "text" &&
		typeof (block as UiTextBlock).text === "string"
		? (block as UiTextBlock)
		: null;
}

export function asThinking(block: UiContentBlock): UiThinkingBlock | null {
	return block.type === "thinking" &&
		typeof (block as UiThinkingBlock).thinking === "string"
		? (block as UiThinkingBlock)
		: null;
}

export function asToolCall(block: UiContentBlock): UiToolCallBlock | null {
	return block.type === "toolCall" &&
		typeof (block as UiToolCallBlock).id === "string" &&
		typeof (block as UiToolCallBlock).name === "string"
		? (block as UiToolCallBlock)
		: null;
}

export function asImage(block: UiContentBlock): UiImageBlock | null {
	return block.type === "image" &&
		typeof (block as UiImageBlock).dataUrl === "string"
		? (block as UiImageBlock)
		: null;
}

export function asBash(block: UiContentBlock): UiBashBlock | null {
	return block.type === "bash" &&
		typeof (block as UiBashBlock).command === "string"
		? (block as UiBashBlock)
		: null;
}

/** Editor chip kind: raster image (thumb), restored upload (uploadPath),
 *  newly-added raw file (fileData) or workspace-path attachment. */
type EditAttKind = "image" | "upload" | "file" | "path";
function editAttKind(att: PromptAttachment): EditAttKind {
	if (att.imageData) return "image";
	if (att.uploadPath) return "upload";
	if (att.fileData) return "file";
	return "path";
}

/** Tooltip label for an editor chip (reuses the chat-input attachment i18n). */
function editAttLabel(att: PromptAttachment, t: Translate): string {
	if (att.editorSnapshot) return `${att.path} · ${t(att.editorSnapshot.dirty ? "currentFileDraft" : "currentFileLabel")}`;
	if (att.imageData) return t("attachImage", { name: att.name ?? "image" });
	if (att.uploadPath) return t("attachFile", { name: att.name ?? att.uploadPath });
	if (att.fileData) return t("attachFile", { name: att.name ?? "file" });
	const base = att.path.split("/").pop() ?? att.path;
	if (att.mode === "lines" && att.lines)
		return t("attachLines", {
			path: base,
			start: att.lines.start,
			end: att.lines.end,
		});
	if (att.mode === "reference") return t("refOnly", { path: base });
	return t("attachContent", { path: base });
}

interface MessageProps {
	incident?: ToolTextIncident;
	recovery?: ToolRecoveryActions;
	toolsRunning?: boolean;
	connected?: boolean;
	bashActive?: boolean;
	currentCommandId?: string;
	toolMessageIds?: ReadonlyMap<string, string>;
	continuation?: boolean;
	/** Previous assistant message also ends with an activity row: tighten the gap to 4px. */
	activityAdjacent?: boolean;
	conversationId?: string;
	message: UiMessage;
	/** toolResult messages by toolCallId (precomputed in MessageList, memoized). */
	toolResults: ReadonlyMap<string, UiMessage>;
	retriedEditIds?: ReadonlySet<string>;
	liveOutputs: ReadonlyMap<string, LiveToolOutput>;
	/** tool_status entries (tool_execution_end) by toolCallId. */
	toolStatuses: ReadonlyMap<string, ToolStatus>;
	streaming: boolean;
	/** True when this is the last rendered message (stream cursor + live blocks). */
	isLast: boolean;
	/** Edit-and-re-ask handler (user messages only). Stable identity — Message is memoized.
	 *  Attachments are the images kept from the original message plus any newly
	 *  pasted/dropped ones; they re-fill the visual context the fork drops. */
	onEdit?: (
		messageId: string,
		text: string,
		attachments?: PromptAttachment[],
		options?: { entryId?: string; newSession?: boolean },
	) => void;
	/** Original attachments attached to this question (precomputed in MessageList
	 *  from the attachment-card run that follows it): pasted/uploaded images
	 *  (imageData), uploaded files (uploadPath) and workspace-path attachments
	 *  (path+mode) — restored in the editor because fork(entry.parent) drops
	 *  the persisted attachment asides. */
	questionAttachments?: PromptAttachment[];
	/** Kill the running bash command from its tool card (agent run continues). */
	onKillBash?: () => void;
	/** When set, shows a collapse button (message was expanded from the collapsed view). */
	onCollapse?: (messageId: string) => void;

	/** Question-nav tag (user questions only): ordinal, active highlight, jump. */
	qnIndex?: number;
	qnActive?: boolean;
	onJump?: (messageId: string) => void;
	/** 是否展开可读思考（设置面板开关；false = 计时下显示一行摘要）。 */
	thinkingWrap?: boolean;
	/** 工具调用是否默认展开（设置面板开关；false = 默认折叠）。 */
	toolsWrap?: boolean;
	/** Identical consecutive user messages render once with a count (3a). */
	repeatCount?: number;
	/** Adjacent identical model errors appear once with this total count. */
	errorRepeatCount?: number;
	/** Newest settled reply: question cards are answerable from the composer. */
	questionsActive?: boolean;
	/** The agent kept going after this reply in the same turn. */
	turnContinues?: boolean;
	/** Nothing follows this reply in the whole transcript: the reader is looking at
	 *  the live tail of the conversation. Drives the edit cards keeping their diff
	 *  open after the call settles (option B). */
	settledTail?: boolean;
}

export const Message = memo(function Message({
	incident,
	recovery,
	toolsRunning,
	connected = true,
	bashActive,
	currentCommandId,
	toolMessageIds,
	continuation,
	activityAdjacent,
	conversationId,
	message,
	toolResults,
	retriedEditIds,
	liveOutputs,
	toolStatuses,
	streaming,
	isLast,
	onEdit,
	onKillBash,
	onCollapse,
	questionAttachments,

	qnIndex,
	qnActive,
	onJump,
	thinkingWrap,
	toolsWrap,
	repeatCount = 1,
	errorRepeatCount = 1,
	questionsActive,
	turnContinues,
	settledTail,
}: MessageProps) {
	const t = useChatT();
	const outputLimited = message.role === "assistant" && message.stopReason === "length" && !turnContinues && !streaming;
	const thinkingOnly = message.role === "assistant" && message.stopReason === "stop" && !streaming && !turnContinues && !message.content.some(block => block.type === "toolCall" || block.type === "text" && typeof block.text === "string" && !!block.text.trim()) && message.content.some(block => block.type === "thinking" && typeof block.thinking === "string" && !!block.thinking.trim());
	const hasPartialReply = message.content.some(block => block.type === "text" && typeof block.text === "string" && !!block.text.trim());
	const cwd = useContext(WorkspacePathContext);
	const background = useContext(BackgroundContext);
	const replyQuestions = useMemo(() => message.role === "assistant" ? message.content.flatMap(block => block.type === "text" && typeof block.text === "string" ? parseReplySegments(block.text).flatMap(segment => segment.kind === "questions" ? segment.questions : []) : []) : [], [message.content, message.role]);
	const answerKey = `${conversationId}:${message.id}`;
	useEffect(() => {
		if (questionsActive && conversationId && replyQuestions.length) return registerQuestions(answerKey, conversationId, replyQuestions);
	}, [questionsActive, conversationId, answerKey, replyQuestions]);
	// Inline edit-and-re-ask editor (user messages only).
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	// Attachments kept for the edited message: pre-filled from the original
	// message's attachment cards (fork drops persisted asides — they live on
	// the old branch past the fork point), extended by paste/drop. Mix of
	// imageData (pasted images), uploadPath (restored uploads), fileData
	// (newly added files) and path+mode (workspace attachments).
	const [editAttachments, setEditAttachments] = useState<PromptAttachment[]>([]);
	const [editDragOver, setEditDragOver] = useState(false);
	// Transient inline notice for the editor (oversized/unreadable dropped
	// files) — Message has no toast access, so it renders under the chips.
	const [editNotice, setEditNotice] = useState<string | null>(null);
	const answerSummary = message.role === "user" ? parseAnswerSummary(message.questionText ?? message.content.map(block => block.type === "text" ? block.text : "").join("\n")) : null;
	const foldableUser = !answerSummary && message.role === "user" && message.content.length > 0 && message.content.every((block) => block.type === "text");
	const userContentRef = useRef<HTMLDivElement>(null);
	const [userExpanded, setUserExpanded] = useState(false);
	const [userOverflow, setUserOverflow] = useState(false);
	const [userLineCount, setUserLineCount] = useState(0);
	useLayoutEffect(() => {
		if (!foldableUser || editing || userExpanded) return;
		const node = userContentRef.current;
		if (!node) return;
		const measure = () => {
			setUserOverflow(node.scrollHeight > node.clientHeight + 2);
			const text = message.content.map((block) => asText(block)?.text ?? "").filter(Boolean).join("\n");
			const explicitLines = text.split(/\r?\n/).length;
			const lineHeight = parseFloat(getComputedStyle(node).lineHeight) || 22;
			setUserLineCount(Math.max(explicitLines, Math.ceil(node.scrollHeight / lineHeight)));
		};
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		measure();
		return () => observer.disconnect();
	}, [foldableUser, message.content, editing, userExpanded]);
	const pushEditNotice = (msg: string) => {
		setEditNotice(msg);
		window.setTimeout(
			() => setEditNotice((cur) => (cur === msg ? null : cur)),
			4000,
		);
	};
	// toolResult content is rendered inside its toolCall card — never standalone
	// (otherwise the same output shows twice: formatted card + plain text).
	if (message.role === "toolResult") return null;
	// A message with no blocks has nothing to show; rendering it anyway leaves an
	// empty meta row and a gap in the transcript (geocheck screenshot: blank box
	// under a prose paragraph). Known custom cards render on their own below, and
	// settled failures / truncations keep their row even with `content: []`.
	if (message.content.length === 0 && !keepsEmptyContentRow(message)) return null;
	if (message.role === "custom" && message.customType === "pi-harness:handoff") return <details className="handoff-record" data-msg-id={message.id}><summary>{t("handoffComplete")}</summary><pre>{message.content.map(block => block.type === "text" ? block.text : "").join("\n")}</pre></details>;
	if (message.role === "custom" && message.customType === "acp-delegate") return <DelegateNotification message={message} />;
	if (message.origin === "auto-recovery") return <div className="tool-reminder-event" data-msg-id={message.id} title={message.content.map(b => b.type === "text" ? b.text : "").join("\n")}><span>↻ {t(message.autoRecovery?.reason === "no-text" ? "runRecoveryNoText" : message.autoRecovery?.reason === "length" ? "runRecoveryLengthEvent" : "runRecoveryRepetitionEvent")}{message.autoRecovery && ` · ${message.autoRecovery.attempt}/${message.autoRecovery.limit}`}{message.timestamp ? ` · ${formatTime(message.timestamp)}` : ""}</span></div>;
	if (message.origin === "auto-reminder") return <div className="tool-reminder-event" data-msg-id={message.id} title={message.content.map(b => b.type === "text" ? b.text : "").join("\n")}><span>↻ {t("toolReminderEvent")}{message.timestamp ? ` · ${formatTime(message.timestamp)}` : ""}</span></div>;
	// SDK system messages are system-prompt snapshots: one quiet divider, not a chat row (3a).
	if (message.role === "system") return null;
	// Attached files are rendered as their own collapsible card, separate from
	// the user message text.
	const isFileAttachment =
		message.role === "custom" && message.customType === "file";
	// Question text for the per-question tag's tooltip.
	const userText = message.questionText ?? message.content
		.map((b) => asText(b)?.text ?? "")
		.filter(Boolean)
		.join("\n");
	// A user message whose text is a `<skill …>` block (the SDK's /skill:name
	// expansion) renders as a compact collapsible skill card instead of dumping
	// the whole SKILL.md into the user bubble — same as the pi CLI.
	const skillBlock = message.role === "user" ? parseSkillBlock(userText) : null;
	const questionText = questionPreviewText(skillBlock
		? skillBlock.userMessage ?? `skill:${skillBlock.name}`
		: userText);
	const canEdit =
		message.role === "user" && !message.archived && !streaming && !!onEdit;
	/** Paste/drop handler inside the edit composer — same downscale pipeline
	 *  as the main input bar so payloads stay under the server's cap. */
	const addEditImageFiles = async (files: File[]) => {
		const added: PromptAttachment[] = [];
		for (const f of files) {
			if (!isRasterImage(f.type)) continue;
			const img = await fileToProcessedImage(f);
			if (!img) continue;
			added.push({
				path: "",
				imageData: img.data,
				mimeType: img.mimeType,
				name: img.name,
			});
		}
		if (added.length > 0) setEditAttachments((prev) => [...prev, ...added]);
	};
	/** Add a raw uploaded file (non-image, dropped in the editor) — read into
	 *  base64 fileData, same 20MB cap as the main input bar. */
	const addEditFile = async (f: File) => {
		if (f.size > MAX_EDIT_UPLOAD_BYTES) {
			pushEditNotice(t("fileTooLarge", { name: f.name, size: 20 }));
			return;
		}
		let base64: string;
		try {
			const dataUrl = await new Promise<string>((res, rej) => {
				const r = new FileReader();
				r.onload = () => res(r.result as string);
				r.onerror = () => rej(r.error ?? new Error("read failed"));
				r.readAsDataURL(f);
			});
			base64 = dataUrl.replace(/^data:[^;]*;base64,/, "");
		} catch {
			pushEditNotice(t("fileLoadFailed", { name: f.name }));
			return;
		}
		setEditAttachments((prev) => [
			...prev,
			{
				path: "",
				fileData: base64,
				name: f.name,
				size: f.size,
				mimeType: f.type || undefined,
			},
		]);
	};
	/** Add any dropped file: raster images through the resize pipeline, all
	 *  other files (incl. SVG) as raw uploads. */
	const addEditDropFiles = async (files: File[]) => {
		const imgs: File[] = [];
		for (const f of files) {
			if (isRasterImage(f.type)) imgs.push(f);
			else void addEditFile(f);
		}
		if (imgs.length > 0) await addEditImageFiles(imgs);
	};
	const startEdit = () => {
		setDraft(
			skillBlock
				? `/skill:${skillBlock.name}${
						skillBlock.userMessage ? ` ${skillBlock.userMessage}` : ""
				  }`
				: message.questionText ?? message.content
						.map((b) => asText(b)?.text ?? "")
						.filter(Boolean)
						.join("\n"),
		);
		setEditAttachments(questionAttachments ?? []);
		setEditing(true);
	};
	const submitEdit = (newSession?: boolean) => {
		const text = draft.trim();
		if (!text) return;
		onEdit?.(
			message.id,
			text,
			// Original attachments (images / uploads / path refs) are always
			// preserved — restoring the visual context the fork would drop; a
			// text-only edit with none stays undefined.
			editAttachments.length > 0 ? editAttachments : undefined,
			{ entryId: message.entryId, newSession },
		);
		setEditing(false);
	};

	// Goal-review verdict cards (server customType "goal-review") and wizard
	// progress cards ("goal-wizard") get a distinct frame so they read as goal
	// feedback rather than a plain plugin message.
	const isGoalReview =
		message.role === "custom" &&
		(message.customType === "goal-review" || message.customType === "goal-wizard");
	const isGoalWizard = message.role === "custom" && message.customType === "goal-wizard";

	const renderContentBlocks = (skipText: boolean): ReactNode[] => {

		// 3a: consecutive thinking/command/search rows share one list.
		const elements: { node: ReactNode; stage?: "command" | "search"; tally?: (stats: ProcessStats) => void }[] = [];
		const push = (node: ReactNode, stage?: "command" | "search", tally?: (stats: ProcessStats) => void) => elements.push({ node, stage, tally });
		const tallyTool = (stats: ProcessStats, view: ToolView, id: string) => {
			stats.toolIds.push(id);
			const state = chatToolState(view);
			stats.toolStates.push(state);
			const failed = state === "failed";
			const running = state === "running";
			if (failed) stats.failed++;
			else if (running) stats.running = true;
			stats.outcomes.push(failed ? "err" : running ? "run" : view.result || view.status ? "ok" : "skip");
			if (view.result || view.status || !view.abandoned) stats.skipped = false;
		};
		// Tools in a message that ended aborted/error and never received a
		// result were never executed (issue #66) — mark them for the cards.
		const abandoned = message.role === "assistant" && (message.stopReason === "aborted" || message.stopReason === "error");
		const viewFor = (item: UiToolCallBlock): ToolView => ({ background: background.tasks?.find(task => task.id === item.id), result: toolResults.get(item.id), nestedCalls: liveNestedCalls(item.id, toolStatuses), liveOutput: liveOutputs.get(item.id)?.text, lastOutputAt: liveOutputs.get(item.id)?.lastOutputAt, connected, codemode: liveOutputs.get(item.id)?.codemode, status: toolStatuses.get(item.id), streaming, ...(abandoned ? { abandoned: true } : {}) });
		const blocks = message.content.filter((block, index) => {
			const thought = asThinking(block);
			return !thought || thought.displaySummary || index === message.content.length - 1;
		});
		for (let i = 0; i < blocks.length; i++) {
			const block = blocks[i];
			if (skipText && block.type === "text") continue;
			const first = asToolCall(block);
			if (first && KNOWLEDGE_TOOLS.has(first.name)) {
				const calls = [first];
				while (i + 1 < blocks.length) {
					const next = asToolCall(blocks[i + 1]);
					if (!next || !KNOWLEDGE_TOOLS.has(next.name)) break;
					calls.push(next); i++;
				}
				push(<KnowledgeGroup key={first.id} items={calls.map(block => ({ block, view: viewFor(block) }))} />);
				continue;
			}
			if (first?.name === "write" || first?.name === "edit") {
				const changes: UiToolCallBlock[] = [first];
				while (i + 1 < blocks.length) {
					const next = asToolCall(blocks[i + 1]);
					if (next?.name !== "write" && next?.name !== "edit") break;
					changes.push(next);
					i++;
				}
				// Settled edits stay in the stream instead of being dropped the moment their
				// result lands, and they keep their diff open while the reader is still on
				// this part of the turn. `live` is what tells the card to hold that open
				// state: true until the reply moves past it (no trailing text and the turn
				// is done), so scrolling back later shows the folded one-row form again.
				// `settledTail` means nothing follows this reply in the transcript, so the
				// reader is on the live edge of the conversation.
				const editsLive = !!settledTail && !turnContinues;
				if (changes.length >= 3) push(<EditWriteGroup key={`${message.id}-${first.id}`} items={changes.map((item) => ({ block: item, view: viewFor(item) }))} retriedIds={retriedEditIds} />);
				else for (const item of changes) push(<EditWriteCard key={`${message.id}-${item.id}`} item={{ block: item, view: viewFor(item) }} retried={retriedEditIds?.has(item.id)} live={editsLive} />);
				continue;
			}
			// bash_task 只是后台命令的 list/read/stop 控制，本质仍是命令运行：
			// 与 bash 同组渲染成命令行（`bash_task list`），不再落回通用工具卡片。
			if (first?.name === "bash" || first?.name === "bash_task") {
				const calls = [first];
				while (i + 1 < blocks.length) {
					const next = asToolCall(blocks[i + 1]);
					if (next?.name !== "bash" && next?.name !== "bash_task") break;
					calls.push(next); i++;
				}
				const items = calls.map((item) => ({ block: item, currentStep: item.id === currentCommandId, view: { ...viewFor(item), streaming: toolsRunning ?? streaming }, messageId: toolMessageIds?.get(item.id) ?? message.id, ...(item.name === "bash_task" ? { command: bashTaskCommand(item.argumentsText) } : {}) }));
				push(<BashGroup flat active={bashActive ?? toolsRunning ?? streaming} key={first.id} items={items} onKill={onKillBash} />, "command", stats => {
					const attempts = latestAttemptStates(items, cwd);
					stats.commands += attempts.length;
					if (bashActive ?? toolsRunning ?? streaming) stats.live = true;
					stats.toolIds.push(...calls.map(call => call.id));
					for (const { state, view } of attempts) {
						stats.toolStates.push(chatToolState(view));
						if (state === "err") stats.failed++;
						// 后台命令（dev server 等）会比本轮活得更久：回合结束后它保留
						// 自己的 Running 行，但不再让组标题和 Thought 继续流光装忙。
						if (state === "run") tallyRunningCommand(stats, !!view.background, !!(bashActive ?? toolsRunning ?? streaming));
						stats.outcomes.push(state === "empty" ? "skip" : state);
						if (state !== "empty" || view.result || view.status) stats.skipped = false;
					}
				});
				continue;
			}
			const stage = first && cardStage(first.name, first.skill);
			if (stage && first) {
				const calls = [first];
				while (i + 1 < blocks.length) {
					const next = asToolCall(blocks[i + 1]);
					if (!next || KNOWLEDGE_TOOLS.has(next.name) || cardStage(next.name, next.skill) !== stage) break;
					calls.push(next);
					i++;
				}
				if (calls.length > 1) {
					const items = calls.map(block => ({ id: block.id, block, view: viewFor(block) }));
					push(<TraceCardGroup key={first.id} stage={stage} items={items}>{items.map(({ block, view }) => block.name === "grep"
						? <GrepSummary key={block.id} block={block} view={view} wrap={toolsWrap} />
						: <ToolCallBlock key={block.id} block={block} view={view} conversationId={conversationId} wrap={toolsWrap} />)}</TraceCardGroup>);
					continue;
				}
			}
			if (first?.skill) {
				push(<ToolCallBlock key={first.id} block={first} view={viewFor(first)} wrap={toolsWrap} />);
				continue;
			}
			if (first?.name === "read") {
				const reads: UiToolCallBlock[] = [first];
				while (i + 1 < blocks.length) {
					const next = asToolCall(blocks[i + 1]);
					if (next?.name !== "read" || next.skill) break;
					reads.push(next);
					i++;
				}
				// 读取打断过程 run，在调用位置正文行级单独成行，不进入命令组或时间线；
				// 连续读取由 ReadGroup 合并为「读取 N 个文件」。
				push(<ReadGroup key={`${message.id}-${first.id}`} items={reads.map((item) => ({ block: item, view: viewFor(item) }))} wrap={toolsWrap} />);
				continue;
			}

			if (first?.name === "grep") {
				push(<GrepSummary key={`${message.id}-${first.id}`} block={first} view={viewFor(first)} wrap={toolsWrap} />, "search", stats => {
					stats.searches++;
					tallyTool(stats, viewFor(first), first.id);
				});
				continue;
			}
			const thinking = message.role === "assistant" ? asThinking(block) : null;
			const lastBlock = i === blocks.length - 1;
			if (thinking) {
				if (!thinking.thinking.trim() && !thinking.displaySummary) continue;
				const segmentId = thinking.segmentId ?? `${message.id}:${i}`;
				const outcome = lastBlock && (message.stopReason === "aborted" || message.stopReason === "error") ? message.stopReason : undefined;
				const live = !outcome && !thinking.ended && lastBlock && isLast && (streaming || connected === false && !!toolsRunning);
				if (live || outcome || thinking.displaySummary) {
					push(<ThinkingBlock key={`${segmentId}:${live ? "live" : "settled"}`} segmentId={`${segmentId}:${live ? "live" : "settled"}`} summary={thinking.displaySummary}
						outcome={outcome} paused={connected === false} wrap={thinkingWrap} streaming={live} />);
				}
				continue;
			}
			const contentNode = <Block key={`${message.id}-${i}`} suppressLeak={!!incident} block={block} user={message.role === "user"}
				toolResults={toolResults} liveOutputs={liveOutputs} toolStatuses={toolStatuses} streaming={streaming}
				runActive={toolsRunning ?? streaming} abandoned={abandoned} isLast={isLast && lastBlock} onKillBash={onKillBash}
				toolsWrap={toolsWrap} answerKey={answerKey} conversationId={conversationId} />;
			const conclusion = message.role === "assistant" && lastBlock && block.type === "text" && asText(block)?.text.trim()
				&& !turnContinues && !toolsRunning && !streaming && !abandoned && message.stopReason !== "length" && !incident;
			push(conclusion ? <section key={i} className="trace-conclusion"><small>{t("traceConclusion")}</small><ReportConclusion.Provider value>{contentNode}</ReportConclusion.Provider></section> : contentNode);
		}
		const grouped: { node: ReactNode; timeline: boolean }[] = [];
		for (let i = 0; i < elements.length; i++) {
			if (!elements[i].stage) { grouped.push({ node: elements[i].node, timeline: false }); continue; }
			const run: ReactNode[] = [];
			const start = i;
			const stats = emptyProcessStats();
			while (i < elements.length && elements[i].stage === elements[start].stage) { elements[i].tally?.(stats); run.push(elements[i++].node); }
			// Prose after the list, or later messages in the turn, mean the agent moved on.
			stats.continued = i < elements.length || !!turnContinues;
			i--;
			// Key by the first row so appending rows during streaming never remounts the list.
			const key = `process-${isValidElement(run[0]) ? run[0].key : start}`;
			// Thinking alone needs no summary header; any tool turns the run into a collapsible group.
			const grouped1 = stats.commands + stats.searches > 0;
			const trace = summarizeTrace(stats.toolIds.map(id => ({
				background: background.tasks?.find(task => task.id === id),
				result: toolResults.get(id), status: toolStatuses.get(id), streaming,
			})));
			grouped.push({ node: grouped1 ? <ProcessGroup trace={trace} connected={connected} key={key} stats={stats} currentCommandId={currentCommandId}>{run}</ProcessGroup> : <div className="process-list" key={key}>{run}</div>, timeline: grouped1 });
		}
		// 只有命令组进入时间线容器；读取等普通行直接落在正文流中。
		const out: ReactNode[] = [];
		for (let i = 0; i < grouped.length; i++) {
			if (!grouped[i].timeline) { out.push(grouped[i].node); continue; }
			const run: ReactNode[] = [];
			const start = i;
			while (i < grouped.length && grouped[i].timeline) run.push(grouped[i++].node);
			i--;
			out.push(<div className="tool-timeline" key={`timeline-${start}`}>{run}</div>);
		}
		return out;
	};

	return (
		<div
			className={`msg msg-${message.role}${isGoalReview ? " msg-goal-review" : ""}${continuation ? " msg-continuation" : ""}${activityAdjacent ? " msg-activity-adjacent" : ""}`}
			data-role={message.role}
			data-msg-id={message.id}
		>
			<div className="msg-meta">
				<span className="msg-role" title={message.role === "assistant" ? [message.model, message.thinkingLevel].filter(Boolean).join(" · ") : undefined}>
					{message.role === "custom"
						? isGoalWizard
							? t("goalWizardCard")
							: isGoalReview
								? t("goalBarTitle")
								: message.customType === "file"
									? t("attachment")
									: `${t("plugin")} · ${message.customType ?? t("unknown")}`
						: roleLabel(message.role, t)}
				</span>

				{/* The selected model is shown once in the toolbar; retain reply provenance on hover. */}

				{message.role === "custom" && message.timestamp && (
					<span className="msg-time" title={[message.model, new Date(message.timestamp).toLocaleString()].filter(Boolean).join(" · ")}>{formatTime(message.timestamp)}</span>
				)}
				{onCollapse && (
					<button
						type="button"
						className="msg-collapse-btn"
						title={t("collapseMsg")}
						onClick={() => onCollapse(message.id)}
					>
						<FiChevronDown /> {t("collapseMsg")}
					</button>
				)}
				{qnIndex !== undefined && onJump && (
					<button
						type="button"
						className={`qn-tag ${qnActive ? "active" : ""}`}
						title={`${qnIndex + 1}. ${questionText}`}
						aria-label={`${qnIndex + 1}. ${questionText}`}
						onClick={() => onJump(message.id)}
					>
						<span className="qn-tag-bar" />
						<span className="qn-tag-idx">{qnIndex + 1}</span>
					</button>
				)}
			</div>
			{(message.label || message.siblings) && <div className="message-tree-controls">
				{message.label && <span className="tree-label">{message.label}</span>}
				{message.siblings && conversationId && <span className="tree-siblings"><button aria-label={t("treePrevious")} disabled={!message.siblings.prevTarget || streaming} onClick={() => navigateSibling(conversationId, message.siblings!.prevTarget!)}>‹</button><span>{message.siblings.index} / {message.siblings.count}</span><button aria-label={t("treeNext")} disabled={!message.siblings.nextTarget || streaming} onClick={() => navigateSibling(conversationId, message.siblings!.nextTarget!)}>›</button></span>}
			</div>}
			<div className="msg-body">
				{editing ? (
					<div
						className={`msg-editor${editDragOver ? " drag-over" : ""}`}
						onDragOver={(e) => {
							e.preventDefault();
							e.stopPropagation();
							setEditDragOver(true);
						}}
						onDragLeave={(e) => {
							if (!e.currentTarget.contains(e.relatedTarget as Node))
								setEditDragOver(false);
						}}
						onDrop={(e) => {
							e.preventDefault();
							e.stopPropagation();
							setEditDragOver(false);
							void addEditDropFiles(
								Array.from(e.dataTransfer?.files ?? []),
							);
						}}
					>
						{editAttachments.length > 0 && (
							<div className="msg-editor-images">
								{editAttachments.map((att, i) => {
									const kind = editAttKind(att);
									return (
										<span
											key={`${att.name ?? att.path ?? "att"}-${i}`}
											className={`msg-editor-img ${kind === "image" ? "" : "file-chip"}`}
											title={editAttLabel(att, t)}
										>
											{kind === "image" ? (
												<img
													src={`data:${att.mimeType ?? "image/png"};base64,${att.imageData}`}
													alt={att.name}
												/>
											) : (
												<span className="msg-editor-file">
													<span className="msg-editor-file-icon">
														{kind === "path" ? (att.mode === "reference" ? <UiIcon name="link" /> : <UiIcon name="paperclip" />) : <UiIcon name="file" />}
													</span>
													<span className="msg-editor-file-name">
														{att.name ?? att.path?.split("/").pop()}
													</span>
												</span>
											)}
											<button
												type="button"
												className="msg-editor-img-remove"
												title={t("removeAttachment")}
												onClick={() =>
													setEditAttachments((prev) =>
														prev.filter((_, j) => j !== i),
													)
												}
											>
												<FiX />
											</button>
										</span>
									);
								})}
							</div>
						)}
						{editNotice && (
							<div className="msg-editor-notice">{editNotice}</div>
						)}
						<textarea
							className="msg-editor-input"
							value={draft}
							autoFocus
							placeholder={t("editPlaceholder")}
							rows={Math.max(2, Math.min(10, draft.split("\n").length + 1))}
							onChange={(e) => setDraft(e.target.value)}
							onPaste={(e) => {
								const images: File[] = [];
								for (const item of e.clipboardData?.items ?? []) {
									if (item.kind === "file" && isRasterImage(item.type)) {
										const f = item.getAsFile();
										if (f) images.push(f);
									}
								}
								if (images.length === 0) return; // plain text paste
								e.preventDefault();
								void addEditImageFiles(images);
							}}
							onKeyDown={(e) => {
								if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
									e.preventDefault();
									submitEdit();
								} else if (e.key === "Escape") {
									setEditing(false);
								}
							}}
						/>
						<div className="msg-editor-actions">
							<details className="tree-edit-menu"><summary>{t("treeEditOptions")}</summary><button disabled={!draft.trim()} onClick={() => submitEdit(true)}>{t("treeFork")}</button></details>
							<span className="msg-editor-hint">
								<FiImage /> {t("editAttachmentHint")}
							</span>
							<button
								type="button"
								className="chip"
								onClick={() => setEditing(false)}
							>
								{t("cancel")}
							</button>
							<button
								type="button"
								className="chip primary"
								disabled={!draft.trim()}
								title={t("reaskFromHere")}
								onClick={() => submitEdit()}
							>
								<FiEdit3 /> {t("reaskFromHere")}
							</button>
						</div>
					</div>
				) : (
					<>
						{message.errorMessage && (
							<div className="msg-error msg-provider-error">
								<FiAlertCircle aria-hidden="true" />
								<span className="msg-provider-error-text">{message.errorMessage}</span>
								{errorRepeatCount > 1 && <span className="msg-error-count" aria-label={t("messageErrorRepeated", { n: errorRepeatCount })}>×{errorRepeatCount}</span>}
							</div>
						)}
						{thinkingOnly && <div className="reply-output-limit" role="status">{t("replyThinkingOnly")}</div>}
						{outputLimited && (
							<div className="msg-error reply-output-limit" role="status">
								<span>{t(hasPartialReply ? "replyLengthLimit" : "replyLengthNoText")}</span>
								{message.usage && <span>{t("replyOutputUsed", { n: message.usage.output })}</span>}
								{isLast && !streaming && !turnContinues && conversationId && hasPartialReply && <div className="reply-output-actions">
									<button type="button" className="btn" onClick={() => appendComposerText(conversationId, t("replyContinuePrompt"))}>{t("replyPrepareContinue")}</button>
								</div>}
							</div>
						)}
						{isFileAttachment ? (
							<AttachmentCard message={message} />
						) : skillBlock ? (
							<>
								<SkillCard block={skillBlock} />
								{skillBlock.userMessage && (
									<div className="msg-text">
										<Markdown text={preserveUserTree(skillBlock.userMessage)} fileLinks />
									</div>
								)}
								{renderContentBlocks(true)}
							</>
						) : message.role === "user" ? (
							<div ref={userContentRef} className={`user-message-content${foldableUser && !userExpanded ? " collapsed" : ""}`}>{answerSummary ? <><AnswerSummary summary={answerSummary} />{message.content.filter(b => b.type === "image").map((b, i) => <Block key={i} block={b} user toolResults={toolResults} liveOutputs={liveOutputs} toolStatuses={toolStatuses} streaming={streaming} isLast={false} />)}</> : message.questionText !== undefined ? <><Markdown text={preserveUserTree(message.questionText)} fileLinks />{message.content.filter(b => b.type === "image").map((b, i) => <Block key={i} block={b} user toolResults={toolResults} liveOutputs={liveOutputs} toolStatuses={toolStatuses} streaming={streaming} isLast={false} />)}</> : renderContentBlocks(false)}</div>
						) : (
							renderContentBlocks(false)
						)}
						{incident && incident.last.id === message.id && incident.state === "stopped" ? <ToolRecoveryCard incident={incident} model={message.model || incident.first.model || t("unknown")} recovery={recovery?.messageId === message.id ? recovery : undefined} /> : incident?.leaks.some(m => m.id === message.id) && <div className="tool-unexecuted-inline"><span>✗</span> {t("toolUnexecutedInline")}{incident.reminders.length > 0 && <small> · {t("toolAutoReminded")}</small>}</div>}
						{message.summaryFiles && <SummaryFilesCard files={message.summaryFiles} conversationId={conversationId} />}
						{message.role === "user" && message.userAttachments?.map((a, i) => <details className="user-attachment-card" key={i}><summary>{a.path}</summary><pre>{a.preview}</pre></details>)}
						{foldableUser && userOverflow && !editing && !skillBlock && <button type="button" className="user-message-expand" onClick={() => setUserExpanded(value => !value)}>{userExpanded ? t("collapseCode") : t("expandAllLines", { n: userLineCount })}</button>}

					</>
				)}
			</div>
			{message.role === "user" && !editing && repeatCount > 1 && <div className="msg-user-foot">
				{repeatCount > 1 && <span className="msg-repeat">{t("repeatedMessage", { n: repeatCount - 1 })}</span>}
			</div>}
			{canEdit && !editing && (
				<div className="msg-actions">
					<button
						type="button"
						className="msg-action"
						title={t("editReaskTip")}
						onClick={startEdit}
					>
						<FiEdit3 /> {t("editReask")}
					</button>
				</div>
			)}
		</div>
	);
});

/** Reply prose, with grilling-style questions lifted into answerable cards (4a). */
/**
 * A long pasted block in a user message reads as a wall of text. Folding it here is
 * display-only: this Markdown is the model's actual input, so nothing is rewritten,
 * and expanding shows the exact text that was sent.
 */
function UserTextBlock({ body }: { body: string }) {
	const t = useChatT();
	const long = body.split("\n").length >= 20 || body.length >= 1200;
	if (!long) return <Markdown text={preserveUserTree(body)} fileLinks />;
	return <details className="user-text-fold">
		<summary>{t("collapseLongMessage")}</summary>
		<Markdown text={preserveUserTree(body)} fileLinks />
	</details>;
}

function ReplyMarkdown({ text, answerKey, conversationId }: { text: string; answerKey?: string; conversationId?: string }) {
	const segments = useMemo(() => parseReplySegments(text), [text]);
	if (segments.length === 1 && segments[0].kind === "markdown") return <Markdown text={text} />;
	return <>{segments.map((segment, index) => segment.kind === "markdown"
		? <Markdown key={index} text={segment.text} />
		: <QuestionCards key={index} questions={segment.questions} answerKey={answerKey} conversationId={conversationId} />)}</>;
}

/** Collapsible card for an attached file (customType "file"). */
function AttachmentCard({ message }: { message: UiMessage }) {
	const t = useChatT();
	const [open, setOpen] = useState(false);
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
				onClick={() => setOpen((v) => !v)}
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

/**
 * Compact collapsible card for a skill invocation (the SDK's /skill:name
 * expansion) — the web counterpart of the CLI's SkillInvocationMessageComponent.
 * Collapsed by default so long SKILL.md content does not push the user's own
 * question out of view; collapsed shows a book icon + skill name + file path,
 * expanded shows the full SKILL.md content. The user's own question (args)
 * renders separately.
 */
function SkillCard({ block }: { block: SkillBlock }) {
	const t = useChatT();
	const [expanded, setExpanded] = useState(false);
	const content = splitFrontmatter(block.content);
	return (
		<div className={`skillcard${expanded ? " expanded" : ""}`}>
			<button
				type="button"
				className="skillcard-head"
				onClick={() => setExpanded((v) => !v)}
				title={block.location}
			>
				<span className="skillcard-icon" aria-hidden="true">◆</span>
				<span className="skillcard-name">{t("skillLabel")} · {block.name}</span>
				{expanded && <span className="skillcard-path">{block.location}</span>}
				<span className="skillcard-action">
					{expanded ? <FiChevronUp /> : <FiChevronDown />}
					{expanded ? t("collapseMsg") : t("expandMsg")}
				</span>
			</button>
			{expanded && (
				<div className="skillcard-body">
					{content.fields.length > 0 && <dl className="toolcall-frontmatter">{content.fields.map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
					<Markdown text={content.body} />
				</div>
			)}
		</div>
	);
}

function Block({
	suppressLeak,
	block,
	user,
	toolResults,
	liveOutputs,
	toolStatuses,
	streaming,
	runActive,
	abandoned,
	isLast,
	onKillBash,
	toolsWrap,
	answerKey,
	conversationId,
}: {
	block: UiContentBlock;
	suppressLeak?: boolean;
	user?: boolean;
	toolResults: ReadonlyMap<string, UiMessage>;
	liveOutputs: ReadonlyMap<string, LiveToolOutput>;
	toolStatuses: ReadonlyMap<string, ToolStatus>;
	streaming: boolean;
	runActive?: boolean;
	/** Owning assistant message ended aborted/error (issue #66). */
	abandoned?: boolean;
	isLast: boolean;
	onKillBash?: () => void;
	/** 工具调用是否默认展开（false = 默认折叠）。 */
	toolsWrap?: boolean;
	/** Set on the newest settled reply: its question cards accept answers (4a). */
	answerKey?: string;
	conversationId?: string;
}) {
	const t = useChatT();
	const text = asText(block);
	if (text) {
		const live = streaming && isLast;
		// Applied while streaming too: a half-emitted tag (`</thin`) simply
		// doesn't match the regex, so there is nothing to false-split on —
		// it folds away the moment the tag completes. Skipping this during
		// streaming meant the leak sat in plain view for the whole turn,
		// which is precisely when the user is watching.
		const failedCall = !user && (!streaming || suppressLeak) ? unexecutedToolText(text.text) : null;
		const displayText = failedCall ? failedCall.before : text.text;
		const leak = user ? null : splitLeakedThinking(displayText);
		const body = leak ? leak.visible : displayText;
		if (!body.trim() && !leak?.leaked.trim() && !failedCall && !text.truncated) return null;
		return (
			<div className={`msg-text${!user && !isLast && isProcessNarration(body) ? " process-narration" : ""}`}>
				{leak?.leaked && !suppressLeak && <LeakedThinkingBlock text={leak.leaked} />}
				{body && <ReplyDocument.Provider value={!user}>{live ? (
						<StreamMarkdown text={user ? preserveUserTree(body) : body} />
					) : user ? (
						<UserTextBlock body={body} />
					) : (
						<ReplyMarkdown text={body} answerKey={answerKey} conversationId={conversationId} />
					)}</ReplyDocument.Provider>}
				{text.truncated && <div className="trunc-note">{t("truncated")}</div>}
			</div>
		);
	}

	const toolCall = asToolCall(block);
	if (toolCall) {
		const result = toolResults.get(toolCall.id);
		const live = liveOutputs.get(toolCall.id);
		const view: ToolView = {
			nestedCalls: liveNestedCalls(toolCall.id, toolStatuses),
			result,
			liveOutput: live?.text,
			lastOutputAt: live?.lastOutputAt,
			codemode: live?.codemode,
			streaming,
			runActive,
			...(abandoned ? { abandoned: true } : {}),
			status: toolStatuses.get(toolCall.id),
		};
		return <ToolCallBlock block={toolCall} conversationId={conversationId} view={view} wrap={toolsWrap} />;
	}

	const image = asImage(block);
	if (image && image.dataUrl) {
		return (
			<div className="msg-image">
				<img src={image.dataUrl} alt="attachment" />
			</div>
		);
	}

	const bash = asBash(block);
	if (bash) {
		return (
			<div className="bashblock">
				<div className="bashblock-command">
					<span className="bashblock-prompt">$</span>
					<code>{bash.command}</code>
					{bash.exitCode !== undefined && (
						<span
							className={`bashblock-exit ${bash.exitCode === 0 ? "ok" : "err"}`}
						>
							{t("exitCode", { code: bash.exitCode })}
						</span>
					)}
					{bash.cancelled && (
						<span className="bashblock-exit err">{t("cancelled")}</span>
					)}
				</div>
				{bash.fullOutputError && <p role="status">{t("fullOutputSaveFailed")}: {bash.fullOutputError}</p>}
				{bash.output && <pre className="bashblock-output">{bash.output}</pre>}
				{bash.truncated && (
					<div className="trunc-note">{t("outputTruncated")}</div>
				)}
			</div>
		);
	}

	return null;
}

export function roleLabel(role: string, t: Translate): string {
	switch (role) {
		case "user":
			return t("role.user");
		case "assistant":
			return t("role.assistant");
		case "toolResult":
			return t("role.tool");
		case "bashExecution":
			return t("role.bash");
		case "branchSummary":
			return t("role.branch");
		case "compactionSummary":
			return t("role.compaction");
		default:
			return role;
	}
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	const hh = String(d.getHours()).padStart(2, "0");
	const mm = String(d.getMinutes()).padStart(2, "0");
	return `${hh}:${mm}`;
}
