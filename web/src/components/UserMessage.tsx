import { useContext, useLayoutEffect, useRef, useState } from "react";
import { FiEdit3, FiImage, FiX } from "react-icons/fi";
import { useT, type Translate } from "../i18n";
import type { PromptAttachment, UiMessage } from "../types";
import { exceedsOmpHistoryLimit } from "../composer-text";
import { parseAnswerSummary } from "../answer-history";
import { isRasterImage, fileToProcessedImage } from "../image-paste";
import { questionTitle } from "../question-markers";
import { preserveUserTree } from "../user-message-presentation";
import { AnswerSummary } from "./AnswerSummary";
import { Markdown } from "./Markdown";
import { UiIcon } from "./UiIcon";
import { CopyButton } from "./copy-button";
import { asText, MessageBody } from "./MessageBody";
import { SearchReveal, useDisclosure } from "./ChatDisclosure";

/** 编辑重问编辑器里直接拖入/粘贴文件的上限（与服务端 MAX_UPLOAD_BYTES 一致）。 */
const MAX_EDIT_UPLOAD_BYTES = 20 * 1024 * 1024;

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


export interface UserProps {
	onEdit?: (messageId: string, text: string, attachments?: PromptAttachment[], options?: { entryId?: string; newSession?: boolean }) => void;
	questionAttachments?: PromptAttachment[];
	qnIndex?: number;
	qnActive?: boolean;
	onJump?: (messageId: string) => void;
	repeatCount?: number;
}

export function UserMessage({ message, onEdit, questionAttachments, qnIndex, qnActive, onJump, repeatCount = 1, streaming }: UserProps & { message: UiMessage; streaming: boolean }) {
	const t = useT();
	const reveal = useContext(SearchReveal) === message.id;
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
	const [userExpanded, toggleUser] = useDisclosure("user:" + message.id, false, reveal);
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
	// Question text for the per-question tag's tooltip.
	const userText = message.questionText ?? message.content
		.map((b) => asText(b)?.text ?? "")
		.filter(Boolean)
		.join("\n");
	const questionText = questionTitle(message);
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
		setDraft(userText);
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


	return <>
		<div className="msg-body" data-editing={editing || undefined}>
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
					{exceedsOmpHistoryLimit(draft) && <div className="composer-receipt-status" role="status">{t("ompHistoryLimit")}</div>}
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
					<div ref={userContentRef} className={"user-message-content" + (foldableUser && !userExpanded ? " collapsed" : "")}>
						{answerSummary ? <AnswerSummary summary={answerSummary} /> : message.questionText !== undefined ?
							<Markdown text={preserveUserTree(message.questionText)} fileLinks /> : null}
						{message.content.map((block, i) => (answerSummary || message.questionText !== undefined) && block.type !== "image" ? null :
							<MessageBody key={i} block={block} user source={message.id} />)}
					</div>
					{message.userAttachments?.map((a, i) => <details className="user-attachment-card" key={i} open={reveal || undefined}><summary>{a.path}</summary><pre>{a.preview}</pre></details>)}
					{foldableUser && userOverflow && <button type="button" className="user-message-expand" aria-expanded={userExpanded} onClick={toggleUser}>{userExpanded ? t("collapseCode") : t("expandAllLines", { n: userLineCount })}</button>}
				</>
			)}
		</div>
		{!editing && <div className="msg-actions">
			{repeatCount > 1 && <span className="msg-repeat">{t("repeatedMessage", { n: repeatCount - 1 })}</span>}
			{qnIndex !== undefined && onJump && <button type="button" className={"qn-tag" + (qnActive ? " active" : "")}
				title={questionText} aria-label={String(qnIndex + 1) + ". " + questionText} onClick={() => onJump(message.id)}>
				<span className="qn-tag-idx">{qnIndex + 1}</span>
			</button>}
			<CopyButton text={userText} />
			{canEdit && <button type="button" className="msg-action" aria-label={t("editReask")} title={t("editReaskTip")} onClick={startEdit}>
				<FiEdit3 />
			</button>}
		</div>}
	</>;
}
