import { RemoteNodePicker } from "./RemoteNodePicker";
import { OmpComposerTools } from "./OmpComposerTools";
import { copyText } from "../clipboard";
import { getClientId } from "../use-chat";
import type { WikiCoordinator } from "../wiki-coordinator";
import { UiIcon } from "./UiIcon";
import { appendChatReference, takeChatReference, type ChatReferenceRequest } from "../chat-reference";
import { queuedMessagePreview } from "../skill-block";
import { TreeDraftRestore } from "./TreeDraftRestore";
import { useExtensionEditor } from "../extension-editor";
import { useComposerAppend, useComposerModelSettings } from "../composer-text";
import type { MutableRefObject, ReactNode } from "react";
import type { CurrentFileContext, ReadCurrentFile, SaveCurrentFile } from "../current-file";
import { mergeCurrentFile } from "../current-file";
import { randomUuid } from "../uuid";
import { memo, useCallback, useId, useLayoutEffect, useEffect, useRef, useState } from "react";
import { FiAlertCircle, FiInfo, FiCornerUpLeft, FiPlus, FiPaperclip, FiArrowUp } from "react-icons/fi";
import type { ClientMessage, WikiProjectReference, PromptAttachment, ServerMessage, ModelInfo, OmpUsageLimit, SlashCommandInfo, UiMessage, UiState } from "../types";
import { useT, useI18n } from "../i18n";
import { isRasterImage } from "../image-paste";

import { isCurrentModelUnavailable, ModelPicker } from "./ModelPicker";
import { UsagePopover } from "./UsagePopover";
import { acceptRecommended, useQuestionAnswers } from "../question-answers";
import { composeAnswers, isAnswered } from "../question-cards";

/** Props are deliberately NARROW (no whole-ChatState object): every field is
 *  stable while tokens stream in (the messages ARRAY reference is kept stable
 *  by the server when the persisted set is unchanged), so the shallow-compared
 *  memo() below skips this input bar on every text delta. */
interface ChatInputProps {
	desktopAudio?: boolean;
	webRtcAudio?: boolean;
	tokensPerSecond?: number | null;
	usageLimit?: OmpUsageLimit | null;
	remoteNode?: { revision?: number; onOpenWorkbench: () => void };
	coordinator?: WikiCoordinator;
	sessionId?: string;
	wikiReferences?: string[];
	wikiProject?: WikiProjectReference | null;
	onRemoveWikiProject?: () => void;
	onCurrentFileIncluded?: (included: boolean) => void;
	onRemoveWikiReference?: (path: string) => void;
	draftStorageKey?: string;
	beforeSend?: (project?: WikiProjectReference | null) => Promise<boolean>;
	cwd: string;
	referenceRequest?: ChatReferenceRequest | null;
	active?: boolean;
	/** Mirrors the preview panel: the file currently open there, or null.
	 *  Drives the current-file chip above the composer. */
	currentFile: CurrentFileContext | null;
	/** Reads the editor snapshot for the open file at submit time. */
	contextReader: MutableRefObject<ReadCurrentFile | null>;
	/** 发送即保存：当前文件有未保存修改时先落盘再发送。 */
	contextSaver: MutableRefObject<SaveCurrentFile | null>;
	stats?: UiState["stats"];
	promptResult: Extract<ServerMessage, { type: "prompt_result" }> | null;
	ready: boolean;
	verifying?: boolean;
	pendingCount?: number;
	queue?: UiState["queue"];
	workingStatus?: ReactNode;
	streaming: boolean;
	silentActivity?: "model" | "tool" | null;
	/** Persisted messages (stable reference while unchanged) — used by /copy. */
	messages: UiMessage[];
	slashCommands: SlashCommandInfo[];
	/** Forwarded to ModelPicker (all fields stable while streaming). */
	modelState: {
		conversationId: string;
		runSettings?: UiState["runSettings"];
		thinkingStatus?: UiState["thinkingStatus"];
		model: UiState["model"];
		routedModel?: UiState["routedModel"];
		wiki?: UiState["wiki"];
	} | null;
	models: ModelInfo[];
	accounts?: import("../types").ModelAccount[];
	modelsLoading: boolean;
	send: (msg: ClientMessage) => boolean;
	/** Active conversation id — tags the optimistic echo so it only renders
	 *  in the conversation it was actually sent from. */
	activeConversationId: string;
	/** Optimistic local echo (see ChatState.pendingEcho) — called right
	 *  alongside the real send() so the user's own message appears instantly
	 *  instead of waiting for the server round trip. */
	setPendingEcho: (conversationId: string, text: string) => void;
	/** Files/folders attached via the right panel / preview, waiting to be sent. */
	attachments: {
		path: string;
		name: string;
		mode: "inline" | "reference" | "lines";
		isDir?: boolean;
		lines?: { start: number; end: number };
		/** Raw pasted/dropped/uploaded image (no workspace path). */
		imageData?: string;
		mimeType?: string;
		/** Raw uploaded file bytes (no workspace path). */
		fileData?: string;
		size?: number;
		/** Stable key for pasted images (path is ""). */
		key?: string;
		marker?: string;
		pasteState?: "reading" | "failed";
	}[];
	onRemoveAttachment: (path: string) => void;
	/** Images pasted into the input / dropped onto it / picked via upload. */
	onAddImageFiles: (files: File[]) => void;
	/** Any dropped/uploaded file (images go through onAddImageFiles instead). */
	onAddPastedFile: (file: File, marker: string) => void;
	onAddLocalFiles: (files: File[]) => void;
	/** Client-side notices (e.g. folders dropped). */
	onNotice: (level: "info" | "warning" | "error", text: string) => void;
	/** Called after a prompt is successfully sent — clears pending attachments. */
	onSent: (conversationId: string, sent: ChatInputProps["attachments"]) => void;
	onRestoreAttachments?: (attachments: PromptAttachment[]) => void;
	/** Opens the custom-model config modal (mobile input row). */
	onManageModels: () => void;
	onImageSettings?: () => void;
}

export const ChatInput = memo(function ChatInput({
	remoteNode, desktopAudio, webRtcAudio, tokensPerSecond, usageLimit, active = true, coordinator, sessionId, cwd, referenceRequest, beforeSend, wikiReferences, wikiProject, onRemoveWikiProject, onCurrentFileIncluded, onRemoveWikiReference, draftStorageKey,
	currentFile, contextReader, contextSaver,
	stats,
	ready, promptResult, verifying, pendingCount = 0, queue, workingStatus,
	streaming,
	silentActivity,
	messages,
	slashCommands,
	modelState,
	models,
	accounts,
	modelsLoading,
	send,
	activeConversationId,
	setPendingEcho,
	attachments,
	onRemoveAttachment,
	onAddImageFiles,
	onAddLocalFiles, onAddPastedFile,
	onNotice,
	onSent,
	onRestoreAttachments,
	onManageModels, onImageSettings,
}: ChatInputProps) {
	const t = useT();
	// Per-conversation chip dismissal: closing the chip hides it until the
	// preview opens a (different) file — key is the open instance id.
	const [dismissed, setDismissed] = useState<Record<string, string>>({});
	const autoFile = currentFile && (wikiReferences !== undefined || dismissed[activeConversationId] !== currentFile.id) ? currentFile : null;
	useEffect(() => { onCurrentFileIncluded?.(!!autoFile); }, [!!autoFile, onCurrentFileIncluded]);
	const preparing = useRef(false);
	const owner = useRef({ cwd, activeConversationId, sessionId });
	owner.current = { cwd, activeConversationId, sessionId };
	const sendLease = useRef<ReturnType<WikiCoordinator["begin"]>>(null);
	const pendingKey = `pi-pending-prompt:${getClientId()}`;
	const [receiptWarning, setReceiptWarning] = useState<"unknown" | "acceptedElsewhere" | null>(null);
	useEffect(() => {
		if (receiptWarning !== "acceptedElsewhere") return;
		const timeout = setTimeout(() => setReceiptWarning(current => current === "acceptedElsewhere" ? null : current), 5000);
		return () => clearTimeout(timeout);
	}, [receiptWarning]);
	const mounted = useRef(true);
	const [submissionEpoch, setSubmissionEpoch] = useState(0);
	const pendingSubmit = useRef<{ id: string; sessionId?: string; conversation: string; text: string; queued: boolean; newSessionCommand?: boolean; attachments: ChatInputProps["attachments"] } | null>(null);

	const { locale } = useI18n();
	const slashDesc = (c: SlashCommandInfo) =>
		locale === "en" && c.descriptionEn ? c.descriptionEn : (c.description ?? "");
	const slashHint = (c: SlashCommandInfo) =>
		locale === "en" && c.argumentHintEn ? c.argumentHintEn : (c.argumentHint ?? "");
	const drafts = useRef(new Map<string, string>());
	const draftKey = useRef(activeConversationId);
	const [text, setText] = useState(() => { try { return draftStorageKey ? sessionStorage.getItem(draftStorageKey) ?? "" : ""; } catch { return ""; } });
	useEffect(() => {
		if (!draftStorageKey) return;
		try { if (text) sessionStorage.setItem(draftStorageKey, text); else sessionStorage.removeItem(draftStorageKey); } catch { /* Optional draft persistence. */ }
	}, [text, draftStorageKey]);
	const [queueOpen, setQueueOpen] = useState(false);
	useEffect(() => { setQueueOpen(false); }, [activeConversationId, streaming]);
	const recallQueue = () => send({ type: "recall_queue", conversationId: activeConversationId, requestId: randomUuid() });
	const removeQueued = (item: { text: string; steer: boolean }) => send({ type: "remove_queued_message", conversationId: activeConversationId, message: item.text, queue: item.steer ? "steering" : "followUp" });
	const promoteQueued = (text: string) => send({ type: "promote_queued_message", conversationId: activeConversationId, message: text });
	const deliverQueueNow = () => send({ type: "abort_and_deliver_queue", conversationId: activeConversationId });
	const stop = () => {
		const accepted = send({ type: "abort" });
		if (!connected) onNotice(accepted ? "warning" : "error", t(accepted ? "stopQueuedAfterReconnect" : "stopUnavailable"));
	};
	const queued = queue ? [...queue.steering.map(text => ({ text, steer: true })), ...queue.followUp.map(text => ({ text, steer: false }))] : [];

	useLayoutEffect(() => {
		// Wiki inputs are keyed by stable SDK session ID; runtime IDs may change
		// while reopening that same session. Keep the persisted draft intact.
		if (draftStorageKey) { draftKey.current = activeConversationId; return; }
		if (draftKey.current !== activeConversationId) {
			if (text) drafts.current.set(draftKey.current, text);
			else drafts.current.delete(draftKey.current);
			draftKey.current = activeConversationId;
			setText(drafts.current.get(activeConversationId) ?? "");
			drafts.current.delete(activeConversationId);
		}
	}, [activeConversationId, text, draftStorageKey]);
	useExtensionEditor(activeConversationId, active, setText);
	// A Run's output is appended, never substituted: handing a result to pi must
	// not destroy a draft the user is halfway through writing.
	useComposerModelSettings(activeConversationId, active && ready, onManageModels);
	useComposerAppend(activeConversationId, active, useCallback((text: string) => setText(value => value.trim() ? `${value}\n\n${text}` : text), []));
	useEffect(() => {
		const pending = pendingSubmit.current;
		if (!pending || promptResult?.requestId !== pending.id) return;
		if (promptResult.receipt === "processing") return;
		pendingSubmit.current = null;
		try { sessionStorage.removeItem(pendingKey); } catch { /* Optional refresh recovery. */ }
		sendLease.current?.release(); sendLease.current = null;
		if (!promptResult.ok) {
			if (["unknown", "missing", "expired", "conflict"].includes(promptResult.receipt ?? "")) setReceiptWarning("unknown");
			return;
		}
		if (pending.sessionId !== sessionId) {
			// /new replaces the native session before its success receipt arrives.
			// Only a command sent by this mounted composer can consume that draft;
			// restored receipts must never clear input belonging to another session.
			if (pending.newSessionCommand && promptResult.commandExecuted &&
				promptResult.sessionId === pending.sessionId && pending.conversation === activeConversationId) {
				setText(value => value === pending.text ? "" : value);
				return;
			}
			setReceiptWarning("acceptedElsewhere"); return;
		}
		if (promptResult.attachmentsConsumed !== false) onSent(pending.conversation, pending.attachments);
		if (pending.conversation === activeConversationId && pending.sessionId === sessionId) {
			setText((value) => value === pending.text ? "" : value);
			if (!pending.queued && !promptResult.commandExecuted && pending.text.trim() !== "/reload") setPendingEcho(activeConversationId, pending.text.trim());
		} else {
			if (drafts.current.get(pending.conversation) === pending.text) drafts.current.delete(pending.conversation);
		}
	}, [promptResult, activeConversationId, sessionId, onSent, setPendingEcho]);
	useEffect(() => {
		if (!pendingSubmit.current) {
			try {
				const saved = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
				if (saved && typeof saved.id === "string" && typeof saved.text === "string" && typeof saved.conversation === "string") {
					pendingSubmit.current = { ...saved, newSessionCommand: false, attachments: [] };
					setText(value => value || saved.text);
				}
			} catch { /* Invalid browser metadata does not permit replay. */ }
		}
		if (!pendingSubmit.current) return;
		const query = () => {
			if (!ready || !pendingSubmit.current) return;
			if (coordinator && !sendLease.current) sendLease.current = coordinator.begin();
			send({ type: "query_prompt_receipt", requestId: pendingSubmit.current.id });
		};
		query();
		const interval = setInterval(query, 2000);
		const timeout = setTimeout(() => {
			clearInterval(interval);
			if (pendingSubmit.current) { pendingSubmit.current = null; sendLease.current?.release(); sendLease.current = null; setReceiptWarning("unknown"); }
		}, 30000);
		return () => { clearInterval(interval); clearTimeout(timeout); };
	}, [ready, pendingKey, send, submissionEpoch]);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; sendLease.current?.release(); }; }, []);
	const [dragOver, setDragOver] = useState(false);
	/** Slash-command picker: non-null while open (filtered by the current input). */
	const [completions, setCompletions] = useState<SlashCommandInfo[] | null>(
		null,
	);
	const [completionIndex, setCompletionIndex] = useState(0);
	/** /help modal — shows the full command catalog. */
	const [showHelp, setShowHelp] = useState(false);
	/** Width captured from the input box when /help opens — the modal overlays
	 *  the whole viewport, so it must measure the chat column to match. */
	const [helpWidth, setHelpWidth] = useState<number | undefined>(undefined);
	const shortcutId = useId();
	const taRef = useRef<HTMLTextAreaElement>(null);
	const consumedReferences = useRef(new Set<string>());
	useEffect(() => {
		const request = takeChatReference(referenceRequest, cwd, activeConversationId, consumedReferences.current);
		if (!request) return;
		setText(previous => appendChatReference(previous, request));
		const frame = requestAnimationFrame(() => {
			taRef.current?.focus({ preventScroll: true });
			taRef.current?.setSelectionRange(taRef.current.value.length, taRef.current.value.length);
		});
		return () => cancelAnimationFrame(frame);
	}, [referenceRequest, cwd, activeConversationId]);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);

	const SOURCE_LABEL: Record<SlashCommandInfo["source"], string> = {
		builtin: t("slashBuiltin"),
		extension: t("slashExtension"),
		prompt: t("slashPrompt"),
		skill: t("slashSkill"),
		plugin: t("slashPlugin"),
	};

	/** Recompute the command picker from the current input text. */
	const updateCompletions = (value: string) => {
		// Match the RAW value (no trim): a trailing space must close the picker
		// so Enter right after it submits instead of completing the command.
		const m = value.match(/^\/([^\s]*)$/);
		if (m && ready) {
			const prefix = m[1].toLowerCase();
			const matches = slashCommands.filter((c) => {
				const name = c.name.toLowerCase();
				if (name.startsWith(prefix)) return true;
				// Namespaced commands ("skill:wayfinder", "prompt:foo") should also
				// match on the part after the colon, so "/wa" finds "/skill:wayfinder"
				// instead of requiring the "skill:" prefix to be typed out first.
				const colon = name.indexOf(":");
				return colon >= 0 && name.slice(colon + 1).startsWith(prefix);
			});
			setCompletions(matches.length > 0 ? matches : null);
			setCompletionIndex(0);
		} else {
			setCompletions(null);
		}
	};

	// Keep the highlighted command visible while navigating with the keyboard
	// (the picker scrolls; arrow keys must not leave the selection off-screen —
	// same behavior as the FooterBar path completions).
	useEffect(() => {
		const el = menuRef.current?.querySelector(".slash-item.active");
		el?.scrollIntoView({ block: "nearest" });
	}, [completionIndex, completions]);

	/** Insert the highlighted command into the input (" /cmd " + rest). */
	const acceptCompletion = (cmd?: SlashCommandInfo) => {
		const list = completions ?? [];
		const pick =
			cmd ?? list[completionIndex % Math.max(list.length, 1)];
		if (!pick) {
			setCompletions(null);
			return;
		}
		// Replace the current "/prefix" token with the completed command. The
		// trailing space closes the picker and lets the user type args right away.
		const m = text.match(/^\/([^\s]*)([\s\S]*)$/);
		const rest = m ? m[2] : "";
		setText(`/${pick.name} ${rest}`);
		setCompletions(null);
		taRef.current?.focus();
	};

	const copyLastAssistant = async () => {
		const msgs = messages;
		const last = [...msgs].reverse().find(
			(m) =>
				m.role === "assistant" &&
				m.content.some((b) => b.type === "text" && (b as { text?: string }).text),
		);
		const textToCopy = last
			?.content.filter((b) => b.type === "text")
			.map((b) => (b as { text: string }).text)
			.join("\n");
		if (!textToCopy) {
			onNotice("warning", t("slashCopyEmpty"));
			return;
		}
		try {
			await copyText(textToCopy, taRef.current?.ownerDocument ?? document);
			onNotice("info", t("slashCopied"));
		} catch {
			onNotice("error", t("slashCopyFailed"));
		}
	};

	const handleFiles = (files: FileList | File[] | null) => {
		if (!files || files.length === 0) {
			// A folder drag lands here with an empty FileList — tell the user.
			onNotice("warning", t("foldersNotSupported"));
			return;
		}
		const images = Array.from(files).filter((f) => isRasterImage(f.type));
		const others = Array.from(files).filter((f) => !isRasterImage(f.type));
		if (images.length > 0) onAddImageFiles(images);
		if (others.length > 0) onAddLocalFiles(others);
	};

	const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
		const data = e.clipboardData;
		if (!data.files.length) return;
		e.preventDefault();
		const input = e.currentTarget;
		const used = new Set(attachments.map(a => a.marker));
		const mark = (file: File) => {
			const label = isRasterImage(file.type) ? "pasteImageMarker" : "pasteFileMarker";
			let n = 1;
			let marker = t(label, { n });
			while (used.has(marker) || input.value.includes(marker)) marker = t(label, { n: ++n });
			used.add(marker);
			onAddPastedFile(file, marker);
			return marker;
		};
		const parts: string[] = [];
		for (const item of data.items) {
			if (item.kind === "file") {
				const file = item.getAsFile();
				if (file) parts.push(mark(file));
			} else if (item.type === "text/plain") parts.push(data.getData("text/plain"));
		}
		if (!data.items.length) parts.push(...Array.from(data.files, mark));
		input.setRangeText(parts.join(" "), input.selectionStart, input.selectionEnd, "end");
		setText(input.value);
	};

	const connected = ready;

	// Re-open the picker when the command catalog arrives late — the user may
	// have typed "/" before the server pushed slash_commands (cold start).
	const lastTextRef = useRef(text);
	useEffect(() => {
		lastTextRef.current = text;
	}, [text]);
	useEffect(() => {
		updateCompletions(lastTextRef.current);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [slashCommands]);

	// Fill the input from the welcome-page example cards.
	useEffect(() => {
		const onFill = (e: Event) => {
			const detail = (e as CustomEvent<string>).detail;
			setText(detail);
			taRef.current?.focus();
		};
		window.addEventListener("pi-web:fill", onFill);
		return () => window.removeEventListener("pi-web:fill", onFill);
	}, []);

	// Esc closes the /help modal.
	useEffect(() => {
		if (!showHelp) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") { e.preventDefault(); setShowHelp(false); }
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [showHelp]);

	// Older browsers need a measurement fallback before paint. Chromium sizes the field in CSS.
	useLayoutEffect(() => {
		if (CSS.supports("field-sizing", "content")) return;
		const ta = taRef.current;
		if (!ta) return;
		ta.style.height = "auto"; // natural height first, then clamp
		const capped = ta.scrollHeight > 180;
		ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`;
		ta.style.overflowY = capped ? "auto" : "hidden";
	}, [text]);

	// 4a: the newest reply's question cards are answered from here.
	const questionState = useQuestionAnswers();
	const answering = !streaming && questionState.active?.conversationId === activeConversationId ? questionState.active : null;
	const [accepted, setAccepted] = useState(false);
	useEffect(() => {
		if (!questionState.acceptedAt) { setAccepted(false); return; }
		setAccepted(true);
		const timer = setTimeout(() => setAccepted(false), 1400);
		return () => clearTimeout(timer);
	}, [questionState.acceptedAt]);
	const choices = answering?.questions ?? [];
	const answeredCount = choices.filter(question => isAnswered(question, questionState.answers, questionState.custom)).length;
	const unanswered = choices.filter(question => !isAnswered(question, questionState.answers, questionState.custom)).map(question => question.id);
	const modelUnavailable = isCurrentModelUnavailable(modelState?.model ?? null, models, modelsLoading);
	const submit = (queue = false, override?: string) => {
		if (verifying) { onNotice("info", t("treeVerifying")); return; }
		const trimmed = (override ?? text).trim();
		const extensionCommand = slashCommands.some(c => c.source === "extension" && c.name === trimmed.slice(1).split(" ", 1)[0]) && trimmed.startsWith("/");
		const hasRawAttach = attachments.some((a) => a.imageData || a.fileData);
		if (attachments.some(a => a.pasteState) || pendingSubmit.current || !connected || (!trimmed && !hasRawAttach)) return;
		// Client-side slash commands (never sent to the server).
		if (trimmed === "/help") {
			// Match the modal width to the input box (the backdrop spans the full
			// viewport, so the CSS max-width would be wider than the chat column).
			const box = taRef.current?.closest(".inputbox")?.getBoundingClientRect();
			setHelpWidth(box?.width);
			setShowHelp(true);
			setText("");
			taRef.current?.focus();
			return;
		}
		if (trimmed === "/copy") {
			setText("");
			taRef.current?.focus();
			void copyLastAssistant();
			return;
		}
		if (modelUnavailable) {
			onNotice("error", t("modelUnavailableSelectAnother"));
			return;
		}
		// While the agent is streaming, the server queues this prompt as a
		// steering message (delivered as soon as the current assistant turn
		// settles, skipping remaining tool calls — the pi CLI Enter semantic)
		// and the agent immediately responds to it — see AgentService.prompt()
		// in agent-service.ts. Follow-up delivery passes queue=true,
		// which the server delivers as followUp instead — the prompt is sent
		// only after the WHOLE run finishes ("AI 生成结束才发送").
		const selectedProject = wikiProject;
		const selectedReferences = wikiReferences ? [...wikiReferences] : [];
		const deliverPrompt = () => {
			if (!mounted.current || (coordinator && !sendLease.current?.current())) return;
			// SDK images follow the text block. Put marked uploads first, in reading order,
			// and bind each in-text image reference to its actual SDK image ordinal.
			const pasted = attachments.filter(a => a.marker && trimmed.includes(a.marker))
				.sort((a, b) => trimmed.indexOf(a.marker!) - trimmed.indexOf(b.marker!));
			const ordered = [...pasted, ...attachments.filter(a => !pasted.includes(a))];
			let imageNumber = 0;
			const imageLabels = new Map<string, string>();
			for (const item of pasted) {
				if (!item.imageData) continue;
				const n = ++imageNumber;
				if (item.marker !== t("pasteImageMarker", { n })) {
					imageLabels.set(item.marker!, `${item.marker}${t("pasteImageOrdinal", { n })}`);
				}
			}
			let outgoing: PromptAttachment[] = ordered.map(({ key, isDir, marker, pasteState, ...attachment }) =>
				marker && attachment.fileData ? { ...attachment, name: `${marker} ${attachment.name}` } : attachment);
			for (const path of selectedReferences) if (!outgoing.some(item => item.path === path && item.mode !== "lines")) outgoing.push({ path, name: path.split("/").at(-1) || path, mode: "reference" });
			// 当前文件 chip：发送时才取编辑器快照（含未保存修改），并取代同路径的
			// 整文件附件 — chip 始终只指向当前打开的文件，不随历史累积。
			if (autoFile && !extensionCommand) {
				const snapshot = contextReader.current?.(autoFile.id);
				if (!snapshot?.editorSnapshot || snapshot.path !== autoFile.path || snapshot.editorSnapshot.cwd !== autoFile.cwd) {
					onNotice("error", t("currentFileUnavailable"));
					return;
				}
				if (new TextEncoder().encode(snapshot.editorSnapshot.text).length > 512 * 1024) {
					onNotice("error", t(/\.ipynb$/i.test(autoFile.path) ? "nbLarge" : "currentFileTooLarge"));
					return;
				}
				if (wikiReferences !== undefined && /\.ipynb$/i.test(autoFile.path) && !snapshot.editorSnapshot.text.trim()) {
					onNotice("error", t("nbNoCells"));
					return;
				}
				outgoing = mergeCurrentFile(outgoing, snapshot);
			}
			const requestId = randomUuid();
			let promptText = trimmed.replace(/\[(?:图片|Image) #\d+\]/g, marker => imageLabels.get(marker) ?? marker);
			if (!/^[\/!]/.test(trimmed)) {
				if (selectedProject) promptText += "\n\n" + t("wikiProjectPrompt", { workspace: selectedProject.workspaceName, path: JSON.stringify(selectedProject.path) });
			}
			if (send({ type: "prompt", wikiProject: selectedProject ? { workspaceId: selectedProject.workspaceId, path: selectedProject.path } : undefined, target: sessionId ? { cwd, conversationId: activeConversationId, sessionId } : undefined, text: promptText, queue, requestId, attachments: outgoing })) {
				pendingSubmit.current = { id: requestId, sessionId, conversation: activeConversationId, text, queued: streaming, newSessionCommand: /^\/new(?:\s|$)/.test(trimmed), attachments };
				try { sessionStorage.setItem(pendingKey, JSON.stringify({ id: requestId, sessionId, conversation: activeConversationId, text, queued: streaming })); } catch { /* Live connection still tracks the receipt. */ }
				setSubmissionEpoch(value => value + 1);
				setReceiptWarning(null);
			}
		};
		const dispatchPrompt = () => {
			if (coordinator && !sendLease.current) { sendLease.current = coordinator.begin(); if (!sendLease.current) return; }
			if (!beforeSend) { deliverPrompt(); if (!pendingSubmit.current) { sendLease.current?.release(); sendLease.current = null; } return; }
			if (preparing.current) return;
			preparing.current = true;
			void beforeSend(selectedProject).then(ok => {
				if (ok && owner.current.cwd === cwd && owner.current.activeConversationId === activeConversationId && owner.current.sessionId === sessionId) deliverPrompt();
			}).catch(error => onNotice("error", (error as Error).message)).finally(() => { preparing.current = false; if (!pendingSubmit.current) { sendLease.current?.release(); sendLease.current = null; } });
		};
		// 发送即保存：携带当前文件且草稿未保存时，先落盘再发送（磁盘 == 快照 ==
		// 模型的工作基准）。落盘冲突/失败由编辑器的冲突 UI 呈现且不回调 —
		// 本次发送被挡住，输入内容保留；保存中无法启动同样阻止。
		if (autoFile && !extensionCommand) {
			const preview = contextReader.current?.(autoFile.id);
			// 尺寸预检放在落盘之前：发不出去的快照不值得写盘。
			if (preview?.editorSnapshot && new TextEncoder().encode(preview.editorSnapshot.text).length > 512 * 1024) {
				onNotice("error", t(/\.ipynb$/i.test(autoFile.path) ? "nbLarge" : "currentFileTooLarge"));
				return;
			}
			if (preview?.editorSnapshot?.dirty && wikiReferences === undefined) {
				const started = contextSaver.current?.(autoFile.id, dispatchPrompt);
				if (!started) {
					onNotice("error", t("currentFileSaving"));
					return;
				}
				return;
			}
		}
		dispatchPrompt();

	};

	const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.nativeEvent.isComposing) return;
		if (e.key === "Enter" && e.ctrlKey) {
			e.preventDefault();
			const input = e.currentTarget;
			const start = input.selectionStart;
			const end = input.selectionEnd;
			setText(value => value.slice(0, start) + "\n" + value.slice(end));
			requestAnimationFrame(() => input.setSelectionRange(start + 1, start + 1));
			return;
		}
		// Only Ctrl+Enter inserts a newline.
		if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); return; }
		// Slash-command picker navigation.
		if (completions && completions.length > 0) {
			switch (e.key) {
				case "ArrowDown":
					e.preventDefault();
					setCompletionIndex((i) => (i + 1) % completions.length);
					return;
				case "ArrowUp":
					e.preventDefault();
					setCompletionIndex(
						(i) => (i - 1 + completions.length) % completions.length,
					);
					return;
				case "Tab":
				case "Enter":
					e.preventDefault();
					acceptCompletion();
					return;
				case "Escape":
					e.preventDefault();
					setCompletions(null);
					return;
			}
		}
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			if (text) setText("");
			else if (streaming) stop();
			return;
		}
		if (e.key === "ArrowUp" && !text && pendingCount === 1) {
			e.preventDefault(); recallQueue(); return;
		}
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			submit(streaming && e.altKey);
		}
	};

	// Both states use the same compact controls in the bottom toolbar.
	const hasDraftContent = Boolean(text.trim()) || attachments.some(a => a.imageData || a.fileData);
	const renderActions = () => (
		<div className="inputbox-actions">
			{streaming ? <button type="button" className="btn composer-action stop" title={`${t("stopTask")} · Esc`} aria-label={t("stopTask")} onClick={stop}><svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="4.5" y="4.5" width="11" height="11" rx="2" /></svg></button> :
			<button type="button" className="btn composer-action send" title={t("composerShortcutHint")} aria-describedby={shortcutId} aria-label={t("sendTip")}
				disabled={!connected || verifying || attachments.some(a => a.pasteState) || (modelUnavailable && text.trim() !== "/help" && text.trim() !== "/copy") || !hasDraftContent}
				onClick={() => submit()}><FiArrowUp strokeWidth={3} aria-hidden="true" /></button>}
		</div>
	);

	return (

		<div
			className={`inputbar${dragOver ? " drop-active" : ""}`}
			onDragOver={(e) => {
				e.preventDefault();
				e.stopPropagation();
				setDragOver(true);
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node)) {
					setDragOver(false);
				}
			}}
			onDrop={(e) => {
				e.preventDefault();
				e.stopPropagation();
				setDragOver(false);
				handleFiles(e.dataTransfer?.files ?? null);
			}}
		>
			{dragOver && (
				<div className="drop-overlay">
					<span><UiIcon name="paperclip" /> {t("dropHereToAttach")}</span>
				</div>
			)}
			{completions && completions.length > 0 && (
				<div className="slash-menu" role="listbox" ref={menuRef} aria-label={t("slashCommands")}>
					<div className="slash-menu-hint">
						<span>{t("slashMenuHint")}</span>
						<span className="slash-menu-close" onClick={() => setCompletions(null)}>
							Esc
						</span>
					</div>
					{completions.map((c, i) => (
						<button
							type="button"
							key={c.name}
							className={`slash-item${i === completionIndex ? " active" : ""}`}
							onMouseEnter={() => setCompletionIndex(i)}
							onClick={() => acceptCompletion(c)}
						>
							<span className="slash-name">/{c.name}</span>
							<span className={`slash-source ${c.source}`}>
								{SOURCE_LABEL[c.source]}
							</span>
							<span className="slash-desc">
								{slashDesc(c)}
								{c.argumentHint && (
									<span className="slash-hint">{slashHint(c)}</span>
								)}
							</span>
						</button>
					))}
				</div>
			)}
			{showHelp && (
				<div className="modal-backdrop" onClick={() => setShowHelp(false)}>
					<div
						className="slash-help"
						style={helpWidth ? { width: helpWidth } : undefined}
						onClick={(e) => e.stopPropagation()}
					>
						<div className="slash-help-head">
							<span><UiIcon name="zap" /> {t("slashHelpTitle")}</span>
							<button
								type="button"
								className="btn"
								onClick={() => setShowHelp(false)}
							>
								{t("close")}
							</button>
						</div>
						<div className="slash-help-body">
							{slashCommands.length === 0 ? (
								<div className="slash-help-empty">{t("slashLoading")}</div>
							) : (
								slashCommands.map((c) => (
									<div className="slash-help-row" key={c.name}>
										<span className="slash-help-cmd">/{c.name}</span>
										<span className={`slash-source ${c.source}`}>
											{SOURCE_LABEL[c.source]}
										</span>
										<span className="slash-help-desc">
											{slashDesc(c)}
											{c.argumentHint && (
												<span className="slash-hint">{slashHint(c)}</span>
											)}
										</span>
									</div>
								))
							)}
						</div>
					</div>
				</div>
			)}
			<TreeDraftRestore conversationId={activeConversationId} active={active} text={text} replace={setText} restoreImages={images => onAddImageFiles(images.map((image, index) => {
				const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
				return new File([bytes], `recalled-${index}.${image.mimeType.split("/")[1] ?? "png"}`, { type: image.mimeType });
			}))} restoreAttachments={onRestoreAttachments} />
			{workingStatus && <div className="composer-working">{workingStatus}</div>}
			{pendingCount > 0 && <div className="composer-queue">
				<div className="composer-queue-head">
					{pendingCount > 1 ? <button type="button" className="queue-toggle" aria-expanded={queueOpen} onClick={() => setQueueOpen(!queueOpen)}>{t("pendingMessages", { n: pendingCount })} {queueOpen ? "▴" : "▾"}</button> : <span className="queue-single"><span className="queue-badge">{t(queued[0]?.steer ? "queueSteerTag" : "queueFollowTag")}</span><span className="queued-text" title={queuedMessagePreview(queued[0]?.text ?? "")}>{queuedMessagePreview(queued[0]?.text ?? "")}</span></span>}
					{pendingCount === 1 && <span className="queue-when">{t(queued[0]?.steer ? "deliverySteerHint" : "deliveryFollowHint")}</span>}
					{pendingCount === 1 && queued[0] && !queued[0].steer && <button type="button" className="queue-item-action" title={t("ompQueuePromote")} disabled={!connected} onClick={() => promoteQueued(queued[0].text)}>{t("ompQueuePromote")}</button>}
					{pendingCount === 1 && queued[0] && <button type="button" className="queue-item-action" title={t("ompQueueRemove")} aria-label={t("ompQueueRemove")} disabled={!connected} onClick={() => removeQueued(queued[0])}>×</button>}
					{streaming && <button type="button" className="queue-item-action" title={t("ompQueueDeliverNow")} disabled={!connected} onClick={deliverQueueNow}>{t("ompQueueDeliverNow")}</button>}
					<button type="button" className="recall-queue" title={t("recallQueue")} disabled={!connected} onClick={recallQueue}><FiCornerUpLeft aria-hidden="true" />{t("recallQueueEdit")}</button>
				</div>
				{queueOpen && pendingCount > 1 && <div className="composer-queue-list">{queued.map((item, i) => <div className="composer-queue-item" key={i}><span className="queue-badge">{t(item.steer ? "queueSteerTag" : "queueFollowTag")}</span><span className="queued-text" title={queuedMessagePreview(item.text)}>{queuedMessagePreview(item.text)}</span><span className="queue-when">{t(item.steer ? "deliverySteerHint" : "deliveryFollowHint")}</span>{!item.steer && <button type="button" className="queue-item-action" title={t("ompQueuePromote")} disabled={!connected} onClick={() => promoteQueued(item.text)}>{t("ompQueuePromote")}</button>}<button type="button" className="queue-item-action" title={t("ompQueueRemove")} aria-label={t("ompQueueRemove")} disabled={!connected} onClick={() => removeQueued(item)}>×</button></div>)}</div>}
			</div>}
			{answering && <div className="question-answer-bar" role="group" aria-label={t("questionSend")}>
				<strong>{t("questionSelected", { n: answeredCount, total: choices.length })}</strong>
				{unanswered.length > 0 && <span>{t("questionPending", { ids: unanswered.slice(0, 3).join("、") + (unanswered.length > 3 ? "…" : "") })}</span>}
				<button type="button" className={`question-accept${accepted ? " accepted" : ""}`} onClick={() => acceptRecommended(answering.key)}>{t(accepted ? "questionAcceptedAll" : "questionAcceptAll")}</button>
				<button type="button" className="question-send" disabled={!connected || answeredCount === 0} onClick={() => submit(false, composeAnswers(answering.questions, questionState.answers, text, questionState.custom))}>{t("questionSend")}</button>
			</div>}
			{wikiProject && <div className="wiki-reference-chips"><button title={wikiProject.path} onClick={onRemoveWikiProject}><span>{wikiProject.workspaceName} / {wikiProject.name}</span><span aria-hidden="true">×</span></button></div>}
			{wikiReferences && wikiReferences.length > 0 && <div className="wiki-reference-chips">{wikiReferences.filter(path => path !== autoFile?.path).map(path => <button key={path} title={path} aria-label={`${t("removeAttachment")} ${path}`} onClick={() => onRemoveWikiReference?.(path)}><span>{path.split("/").at(-1)}</span><span aria-hidden="true">×</span></button>)}</div>}
			<div className={`inputbox chat-composer${hasDraftContent ? " has-draft" : ""}`}>
			{receiptWarning && <div className="composer-receipt-status" role="status"><FiInfo aria-hidden="true" /> {t(receiptWarning === "unknown" ? "promptReceiptUnknown" : "promptReceiptAcceptedElsewhere")}</div>}
			{(attachments.length > 0 || autoFile) && (
				<div className="attach-row">
					{autoFile && <span className="attach-chip current-file" title={`${autoFile.cwd}/${autoFile.path}`}>
						@{autoFile.name}{autoFile.dirty ? ` · ${t("currentFileUnsaved")}` : ""}
						{wikiReferences === undefined && <button type="button" className="attach-remove" title={t("removeAttachment")}
							onClick={() => setDismissed((previous) => ({ ...previous, [activeConversationId]: autoFile.id }))}>×</button>}
					</span>}
					{attachments.map((a) => (
						<span
							key={a.key ?? `${a.path}|${a.mode}|${a.lines ? `${a.lines.start}-${a.lines.end}` : ""}`}
							className={`attach-chip${a.marker ? " pasted" : ""} ${a.imageData ? "image" : a.fileData ? "file" : a.mode}`}
							title={
								a.imageData
									? t("attachImage", { name: a.name })
									: a.fileData
										? t("attachFile", { name: a.name })
										: a.isDir
											? t("folderRef", { path: a.path })
											: a.mode === "reference"
												? t("refOnly", { path: a.path })
												: a.mode === "lines" && a.lines
													? t("attachLines", {
															path: a.path,
															start: a.lines.start,
															end: a.lines.end,
														})
													: t("attachContent", { path: a.path })
							}
						>
							{a.marker && a.imageData ? <img className="attach-thumbnail" width={32} height={32} alt="" decoding="async" src={`data:${a.mimeType || "image/png"};base64,${a.imageData}`} /> : a.imageData
								? <UiIcon name="image" />
								: a.fileData
									? <UiIcon name="file" />
									: a.isDir
										? <UiIcon name="folder" />
										: a.mode === "reference"
											? <UiIcon name="link" />
											: <UiIcon name="paperclip" />}{" "}
							{a.marker ? <span className="attach-caption">
								<strong>{a.marker.slice(1, -1)}</strong>
								{(!a.imageData || !/^image\.(?:png|jpe?g|webp)$/i.test(a.name)) && <span className="attach-filename">{a.name}</span>}
								{a.pasteState && <span role="status">{t(a.pasteState === "reading" ? "loading" : "pasteFailed")}</span>}
							</span> : a.name}
							{a.mode === "lines" && a.lines && (
								<span className="attach-range">
									L{a.lines.start}-{a.lines.end}
								</span>
							)}
							<button
								type="button"
								className="attach-remove"
								title={`${t("removeAttachment")} · ${a.marker ?? ""} ${a.name}`.trim()}
								aria-label={`${t("removeAttachment")} ${a.marker ?? ""} ${a.name}`.trim()}
								onClick={() => {
									if (a.marker) setText(value => value.replaceAll(a.marker!, ""));
									onRemoveAttachment(a.key ?? a.path);
								}}
							>
								×
							</button>
						</span>
					))}
					<span className="attach-hint">{t("attachHint")}</span>
				</div>
			)}

				<input
					ref={fileInputRef}
					type="file"
					multiple
					hidden
					onChange={(e) => {
						handleFiles(e.target.files);
						e.target.value = ""; // allow re-picking the same file
					}}
				/>
				<div className="inputbox-row">
					<button
						type="button"
						className="btn attach-img"
						title={t("uploadFile")}
						disabled={!connected}
						onClick={() => fileInputRef.current?.click()}
					>
						<FiPaperclip />
					</button>
					<textarea
						ref={taRef}
						className="chat-prompt-field"
						aria-label={t("composerPlaceholder")}
						aria-describedby={connected ? shortcutId : undefined}
						value={text}
						rows={1}
						placeholder={t(!connected ? "placeholderConnecting" : streaming && silentActivity ? "placeholderModelSilent" : !streaming && answering ? "questionPlaceholder" : "composerPlaceholder")}
						disabled={!connected}
						onChange={e => {
							setText(e.currentTarget.value);
							updateCompletions(e.currentTarget.value);
						}}
						onKeyDown={onKeyDown}
						onPaste={onPaste}
					/>
				</div>
				{/* Mobile second line: model/thinking left, file/send right — the top
				    bar folds those away on phones (styles.css ≤768px). */}

				{modelUnavailable && <p className="composer-model-warning" role="status"><FiAlertCircle aria-hidden="true" />{t("modelUnavailableSelectAnother")}</p>}
				<div className="input-tools">
					<div className="input-tools-left">
						{active && wikiReferences === undefined && <OmpComposerTools key={activeConversationId} conversationId={activeConversationId} audio={desktopAudio} webRtcAudio={webRtcAudio} ready={connected} text={text} cursor={() => taRef.current?.selectionEnd ?? text.length} send={send} insert={value => {
							const start = taRef.current?.selectionStart ?? text.length, end = taRef.current?.selectionEnd ?? start;
							setText(s => s.slice(0, start) + value + s.slice(end));
							requestAnimationFrame(() => { taRef.current?.focus(); taRef.current?.setSelectionRange(start + value.length, start + value.length); });
						}} />}
						{remoteNode && sessionId ? <RemoteNodePicker key={`${activeConversationId}:${sessionId}`} cwd={cwd} conversationId={activeConversationId} sessionId={sessionId} ready={connected} revision={remoteNode.revision} onOpenWorkbench={remoteNode.onOpenWorkbench} onUpload={() => fileInputRef.current?.click()}>
						</RemoteNodePicker> : <>
						<button type="button" className="btn composer-attach" title={t("uploadFile")} disabled={!connected} onClick={() => fileInputRef.current?.click()}><FiPlus /></button>
						</>}
						<ModelPicker
							state={modelState}
							models={models}
							accounts={accounts} modelsLoading={modelsLoading}
							send={send}
							onManageModels={onManageModels}
							compact
						/>

					</div>
					<div className="input-tools-right">
						<UsagePopover stats={stats} conversationId={activeConversationId} tokensPerSecond={tokensPerSecond} usageLimit={usageLimit} send={send} />
						<button
							type="button"
							className="btn attach-img"
							title={t("uploadFile")}
							disabled={!connected}
							onClick={() => fileInputRef.current?.click()}
						>
							<FiPaperclip />
						</button>
						{renderActions()}
					</div>
				</div>
			</div>
			{connected && <p className="visually-hidden composer-shortcuts" id={shortcutId}>{t("composerShortcutHint")}</p>}
		</div>
	);
});
