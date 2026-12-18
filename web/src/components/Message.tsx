import { hasThought } from "../assistant-content";
import { memo, useEffect, useMemo } from "react";
import { FiAlertCircle } from "react-icons/fi";
import { useT } from "../i18n";
import type { UiMessage } from "../types";
import { navigateSibling } from "../tree-events";
import { openActivity } from "../activity-links";
import { parseReplySegments } from "../question-cards";
import { keepsEmptyContentRow } from "../assistant-error-presentation";
import { registerQuestions } from "../question-answers";
import { unexecutedInReply } from "../tool-text";
import { interrupted, type TranscriptPart } from "../chat-transcript";
import { DelegateNotification } from "./DelegateNotification";
import { ReportConclusion } from "./Markdown";
import { SummaryFilesCard } from "./SummaryFilesCard";
import { AttachmentCard, BackgroundResult, MessageBody } from "./MessageBody";
import { ExecutionGroup, type ExecutionProps } from "./ExecutionGroup";
import { UserMessage, type UserProps } from "./UserMessage";

interface MessageProps extends ExecutionProps, UserProps {
	message: UiMessage;
	parts?: TranscriptPart[];
	live?: boolean;
	isLast?: boolean;
	errorRepeatCount?: number;
	questionsActive?: boolean;
	turnContinues?: boolean;
	canOpenSession?: boolean;
}

export const Message = memo(function Message(props: MessageProps) {
	const { message, conversationId, streaming, isLast, live, turnContinues, questionsActive, errorRepeatCount = 1, canOpenSession } = props;
	const t = useT();
	const plainTool = useMemo(() => unexecutedInReply(message), [message]);
	const outputLimited = message.role === "assistant" && message.stopReason === "length" && !turnContinues && !streaming;
	const thinkingOnly = message.role === "assistant" && message.stopReason === "stop" && !streaming && !turnContinues && !message.content.some(block => block.type === "toolCall" || block.type === "text" && typeof block.text === "string" && !!block.text.trim()) && message.content.some(hasThought);
	const hasPartialReply = message.content.some(block => block.type === "text" && typeof block.text === "string" && !!block.text.trim());
	const replyQuestions = useMemo(() => message.role === "assistant" ? message.content.flatMap(block => block.type === "text" && typeof block.text === "string" ? parseReplySegments(block.text).flatMap(segment => segment.kind === "questions" ? segment.questions : []) : []) : [], [message.content, message.role]);
	const answerKey = `${conversationId}:${message.id}`;
	useEffect(() => {
		if (questionsActive && conversationId && replyQuestions.length) return registerQuestions(answerKey, conversationId, replyQuestions);
	}, [questionsActive, conversationId, answerKey, replyQuestions]);

	if (message.role === "system" || message.role === "toolResult") return null;
	if (message.role === "custom" && message.customType === "async-result" && message.jobs?.length) {
		return <BackgroundResult message={message} wrap={props.toolsWrap} />;
	}
	if (!message.content.length && !keepsEmptyContentRow(message)) return null;
	if (message.role === "custom" && message.customType === "acp-delegate") return <DelegateNotification message={message} />;
	const isFileAttachment = message.role === "custom" && message.customType === "file";
	const assistant = message.role === "assistant";
	const title = message.role === "branchSummary" ? t("role.branch") : message.role === "compactionSummary" ? t("role.compaction") : null;
	const parts = props.parts ?? message.content.map((block, index) => ({ kind: "body" as const, block, index }));
	return (
		<div className={"msg msg-" + message.role} data-role={message.role} data-msg-id={message.id}>
			{title && <h3 className="msg-section-title">{title}</h3>}
			{(message.label || message.siblings) && <div className="message-tree-controls">
				{message.label && <span className="tree-label">{message.label}</span>}
				{message.siblings && conversationId && <span className="tree-siblings"><button aria-label={t("treePrevious")} disabled={!message.siblings.prevTarget || streaming} onClick={() => navigateSibling(conversationId, message.siblings!.prevTarget!)}>‹</button><span>{message.siblings.index} / {message.siblings.count}</span><button aria-label={t("treeNext")} disabled={!message.siblings.nextTarget || streaming} onClick={() => navigateSibling(conversationId, message.siblings!.nextTarget!)}>›</button></span>}
			</div>}
			{message.role === "user" ? <UserMessage {...props} /> : <div className="msg-body">
				{isFileAttachment ? <AttachmentCard message={message} /> : parts.map(part => {
					if (part.kind === "work") return <ExecutionGroup key={part.slot} work={part} {...props} />;
					const last = part.index === message.content.length - 1;
					const conclusion = assistant && last && !turnContinues && !streaming && !interrupted(message) && !plainTool;
					return <ReportConclusion.Provider key={part.index} value={!!conclusion}>
						<MessageBody block={part.block} failedCall={last ? plainTool : null} live={live && last}
							immediate={!last || props.connected === false || interrupted(message) || !!replyQuestions.length}
							source={message.id} answerKey={answerKey} conversationId={conversationId} />
					</ReportConclusion.Provider>;
				})}
				{message.errorMessage && (
					<div className="msg-error msg-provider-error">
						<FiAlertCircle aria-hidden="true" />
						<span className="msg-provider-error-text">{message.errorMessage}</span>
						{errorRepeatCount > 1 && <span className="msg-error-count" aria-label={t("messageErrorRepeated", { n: errorRepeatCount })}>×{errorRepeatCount}</span>}
					</div>
				)}
				{!!message.diagnostics?.length && (
					<div className="reply-output-limit" role="status">
						{message.diagnostics.map((diagnostic, index) => (
							<span key={`${diagnostic.type}-${index}`} title={diagnostic.type}>{diagnostic.message}</span>
						))}
					</div>
				)}
				{thinkingOnly && <div className="reply-output-limit" role="status">{t("replyThinkingOnly")}</div>}
				{outputLimited && (
					<div className="msg-error reply-output-limit" role="status">
						<span>{t(hasPartialReply ? "replyLengthLimit" : "replyLengthNoText")}</span>
						{message.usage && <span>{t("replyOutputUsed", { n: message.usage.output })}</span>}
						{isLast && canOpenSession && conversationId && hasPartialReply && <div className="reply-output-actions">
							<button type="button" className="btn" onClick={() => openActivity(conversationId, "session")}>{t("activitySession")}</button>
						</div>}
					</div>
				)}
				{plainTool && <div className="unexecuted-tool" role="status">
					<header><strong>{t("toolUnexecutedTitle")}</strong></header>
					<p>{t("unexecutedToolHint", { model: message.model || t("unknown") })}</p>
					<details><summary className="tool-recovery-raw">{t("toolRecoveryRaw")}</summary><pre>{plainTool.raw}</pre></details>
				</div>}
				{message.summaryFiles && <SummaryFilesCard files={message.summaryFiles} conversationId={conversationId} />}
			</div>}
		</div>
	);
});
