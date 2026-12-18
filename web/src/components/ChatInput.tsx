import { preview as available } from "../preview";
import { uploadAudioType } from "../../../server/upload-types.js";
import { ComposerAttachments } from "./ComposerAttachments";
import { ComposerQueue } from "./ComposerQueue";
import { ComposerScene } from "./ComposerScene";
import { useComposerChoices } from "./ComposerChoices";
import { RemoteNodePicker } from "./RemoteNodePicker";
import { privateCommand, useWorkbenchCommands } from "./WorkbenchCommands";
import { OmpModePicker } from "./OmpModePicker";
import { OmpComposerTools } from "./OmpComposerTools";
import { copyText } from "../clipboard";
import { getClientId } from "../use-chat";
import type { WikiCoordinator } from "../wiki-coordinator";
import { UiIcon } from "./UiIcon";
import { appendChatReference, takeChatReference, type ChatReferenceRequest } from "../chat-reference";
import { TreeDraftRestore } from "./TreeDraftRestore";
import { useExtensionEditor } from "../extension-editor";
import { useComposerAppend, useComposerModelSettings } from "../composer-text";
import type { MutableRefObject, ReactNode } from "react";
import type { CurrentFileContext, ReadCurrentFile, SaveCurrentFile } from "../current-file";
import { mergeCurrentFile, snapshotTooLarge } from "../current-file";
import { WikiSnapshotRange, type WikiExcerpt } from "./WikiSnapshotRange";
import { randomUuid } from "../uuid";
import { memo, useCallback, useId, useImperativeHandle, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { FiAlertCircle, FiInfo, FiPlus, FiArrowUp, FiX } from "react-icons/fi";
import type { ClientMessage, WikiProjectReference, PromptAttachment, ServerMessage, ModelInfo, OmpUsageLimit, SlashCommandInfo, UiState } from "../types";
import { useT, useI18n } from "../i18n";
import { isRasterImage } from "../image-paste";

import { isCurrentModelUnavailable, ModelPicker } from "./ModelPicker";
import { UsagePopover } from "./UsagePopover";
import { acceptRecommended, useQuestionAnswers } from "../question-answers";
import { composeAnswers, isAnswered } from "../question-cards";

/** Narrow props let this memoized composer skip streaming text deltas. */
export interface ChatInputProps {
	skillInputRef?: MutableRefObject<((command: string) => boolean) | null>;
	hostId?: string;
	browserInputRef?: MutableRefObject<((owner: string, screenshot?: File) => boolean) | null>;
	continueShortcuts?: string;
	bashRunning?: boolean;
	ompReady?: boolean;
	wikiNeedsModel?: boolean;
	interactive?: UiState["plan"];
	hasGoal?: boolean;
	desktopAudio?: boolean;
	webRtcAudio?: boolean;
	tokensPerSecond?: number | null;
	usageLimit?: OmpUsageLimit | null;
	remoteNode?: { revision?: number; onOpenWorkbench: () => void };
	coordinator?: WikiCoordinator;
	sessionId?: string;
	wikiReferences?: string[];
	/** Let a disconnected Wiki keep drafting without enabling send or tools. */
	draftOnly?: boolean;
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
	slashCommands: SlashCommandInfo[];
	/** Forwarded to ModelPicker (all fields stable while streaming). */
	modelState: {
		conversationId: string;
		runSettings?: UiState["runSettings"];
		thinkingStatus?: UiState["thinkingStatus"];
		thinkingLevel: UiState["thinkingLevel"];
		availableThinkingLevels: UiState["availableThinkingLevels"];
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
		audioRef?: PromptAttachment["audioRef"];
		uploadPath?: string;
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
	onManageModels: (provider?: string) => void;
	sessions?: import("../types").SessionSummary[];
	sessionFile?: string | null;
	onImageSettings?: () => void;
}

export const ChatInput = memo(function ChatInput({
	skillInputRef,
	browserInputRef, hostId,
	wikiNeedsModel,
	remoteNode, continueShortcuts, bashRunning, ompReady, interactive, hasGoal, desktopAudio, webRtcAudio, tokensPerSecond, usageLimit, active = true, coordinator, sessionId, cwd, referenceRequest, beforeSend, draftOnly, wikiReferences, wikiProject, onRemoveWikiProject, onCurrentFileIncluded, onRemoveWikiReference, draftStorageKey,
	currentFile, contextReader, contextSaver,
	stats,
	ready, promptResult, verifying, pendingCount = 0, queue, workingStatus,
	streaming,
	silentActivity,
	slashCommands: catalog,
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
	onManageModels, onImageSettings, sessions, sessionFile,
}: ChatInputProps) {
	const t = useT();
	// Per-conversation chip dismissal: closing the chip hides it until the
	// preview opens a (different) file — key is the open instance id.
	const [dismissed, setDismissed] = useState<Record<string, string>>({});
	const autoFile = currentFile && (wikiReferences !== undefined || dismissed[activeConversationId] !== currentFile.id) ? currentFile : null;
	useEffect(() => { onCurrentFileIncluded?.(!!autoFile); }, [!!autoFile, onCurrentFileIncluded]);
	const [excerpt, setExcerpt] = useState<WikiExcerpt | null>(null);
	const [limitReached, setLimitReached] = useState(false);
	const range = excerpt && excerpt.id === autoFile?.id ? excerpt : null;
	useEffect(() => { setExcerpt(null); setLimitReached(false); }, [autoFile?.id]);
	useEffect(() => { if (!autoFile?.oversize) setLimitReached(false); }, [autoFile?.oversize]);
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
	const pendingSubmit = useRef<{ id: string; sessionId?: string; conversation: string; text: string; queued: boolean; preserveDraft?: boolean; attachments: ChatInputProps["attachments"] } | null>(null);

	const { locale } = useI18n();
	const drafts = useRef(new Map<string, string>());
	const storageKey = (id: string) => id && !id.startsWith("pending:") ? "pi-chat-draft:" + getClientId() + ":" + id : undefined;
	const readDraft = (id: string) => {
		try { const key = storageKey(id); return key ? sessionStorage.getItem(key) ?? "" : ""; }
		catch { return ""; }
	};
	const draftKey = useRef(activeConversationId);
	const [text, setText] = useState(() => { try { return draftStorageKey ? sessionStorage.getItem(draftStorageKey) ?? "" : readDraft(activeConversationId); } catch { return ""; } });
	useLayoutEffect(() => {
		// A version mismatch may require a manual page reload. Persist under
		// the original conversation only, never under an incoming project.
		const key = draftStorageKey ?? storageKey(draftKey.current);
		if (!key) return;
		try {
			if (text && !privateCommand(text)) sessionStorage.setItem(key, text);
			else sessionStorage.removeItem(key);
		} catch { /* Private browsing may disable storage. Keep the in-memory draft. */ }
	}, [text, draftStorageKey, activeConversationId]);
	const stop = () => {
		const accepted = send({ type: "abort" });
		if (!connected) onNotice(accepted ? "warning" : "error", t(accepted ? "stopQueuedAfterReconnect" : "stopUnavailable"));
	};

	useLayoutEffect(() => {
		// Wiki inputs are keyed by stable OMP session ID; runtime IDs may change
		// while reopening that same session. Keep the persisted draft intact.
		if (draftStorageKey) { draftKey.current = activeConversationId; return; }
		if (draftKey.current !== activeConversationId) {
			if (text && !privateCommand(text)) drafts.current.set(draftKey.current, text);
			else drafts.current.delete(draftKey.current);
			draftKey.current = activeConversationId;
			setText(drafts.current.get(activeConversationId) ?? readDraft(activeConversationId));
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
			setReceiptWarning("acceptedElsewhere"); return;
		}
		if (pending.preserveDraft) return;
		if (promptResult.attachmentsConsumed !== false) setExcerpt(null);
		if (promptResult.attachmentsConsumed !== false) onSent(pending.conversation, pending.attachments);
		if (pending.conversation === activeConversationId && pending.sessionId === sessionId) {
			setText((value) => value === pending.text ? "" : value);
			if (!pending.queued && !promptResult.commandExecuted) setPendingEcho(activeConversationId, pending.text.trim());
		} else {
			if (drafts.current.get(pending.conversation) === pending.text) drafts.current.delete(pending.conversation);
		}
	}, [promptResult, activeConversationId, sessionId, onSent, setPendingEcho]);
	useEffect(() => {
		if (!pendingSubmit.current) {
			try {
				const saved = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
				if (saved && typeof saved.id === "string" && typeof saved.text === "string" && typeof saved.conversation === "string") {
					pendingSubmit.current = { ...saved, attachments: [] };
					if (!saved.preserveDraft) setText(value => value || saved.text);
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
	const shortcutId = useId();
	const ordinaryChat = wikiReferences === undefined && !modelState?.wiki;
	const [mode, setMode] = useState<"draft" | "chat">("chat");
	const draftMode = ordinaryChat && mode === "draft";
	const draftHint = t("composerDraftShortcutHint", { keys: document.documentElement.dataset.platform === "darwin" ? "⌘+Enter" : "Ctrl+Enter" });
	const shortcutHint = draftMode ? draftHint : t("composerShortcutHint");
	const draftCount = useMemo(() => draftMode ? Array.from(text).length.toLocaleString(locale) : "", [draftMode, text, locale]);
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

	// Let React commit the textarea value, then place the caret in the
	// same commit. Waiting for a frame can undo a newer selection.
	const pendingCaret = useRef<{ value: string; position: number }>();
	const insertDraft = useCallback((value: string, start?: number, end?: number) => {
		const input = taRef.current;
		if (!input) return;
		const from = start ?? input.selectionStart;
		const next = input.value.slice(0, from) + value + input.value.slice(end ?? input.selectionEnd);
		const position = from + value.length;
		input.focus({ preventScroll: true });
		if (input.value === next) { input.setSelectionRange(position, position); return; }
		pendingCaret.current = { value: next, position };
		setText(next);
	}, []);
	useLayoutEffect(() => {
		const caret = pendingCaret.current;
		pendingCaret.current = undefined;
		if (caret?.value === text) taRef.current?.setSelectionRange(caret.position, caret.position);
	}, [text]);
	const workbench = useWorkbenchCommands({ sessions, sessionFile, interactive, hasGoal, slashCommands: catalog, activeConversationId,
		ready, streaming, accounts, send, onNotice, onManageModels, onImageSettings, modelState, desktopAudio, webRtcAudio });
	const slashCommands = ordinaryChat ? workbench.commands : catalog;
	const picker = useComposerChoices({
		active: ready && active, conversationId: activeConversationId, text, insertDraft, send, input: taRef, slashCommands,
		roles: false, onNotice,
	});
	// Fetch from the active native session. Visible history may be paged or truncated.
	const copyRequest = useRef<{ id: string; targeted: boolean } | null>(null);
	useEffect(() => () => { copyRequest.current = null; }, [activeConversationId, sessionId, ready, active]);
	useEffect(() => {
		const receive = (event: Event) => {
			const reply = (event as CustomEvent<Extract<ServerMessage, { type: "omp_last_assistant_result" }>>).detail;
			if (!copyRequest.current || reply?.requestId !== copyRequest.current.id || reply.conversationId !== activeConversationId) return;
			const { targeted } = copyRequest.current;
			copyRequest.current = null;
			if (!reply.text) { onNotice("warning", t(targeted ? "slashCopyTargetEmpty" : "slashCopyEmpty")); return; }
			void copyText(reply.text, taRef.current?.ownerDocument ?? document).then(
				() => onNotice("info", t(targeted ? "copied" : "slashCopied")),
				() => onNotice("error", t("slashCopyFailed")),
			);
		};
		window.addEventListener("omp_last_assistant_result", receive);
		return () => window.removeEventListener("omp_last_assistant_result", receive);
	}, [activeConversationId, onNotice, t]);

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
		insertDraft(parts.join(" "));
	};

	const connected = ready;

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

	// Older browsers need a measurement fallback before paint. Chromium sizes the field in CSS.
	useLayoutEffect(() => {
		if (CSS.supports("field-sizing", "content")) return;
		const ta = taRef.current;
		if (!ta) return;
		ta.style.height = "auto";
		// Both modes use their CSS min/max heights, including after a resize.
		ta.style.height = `${ta.scrollHeight}px`;
		ta.style.overflowY = "auto";
	}, [text, draftMode]);

	// 4a: the newest reply's question cards are answered from here.
	const questionState = useQuestionAnswers();
	const answering = !streaming && questionState.active?.conversationId === activeConversationId ? questionState.active : null;
	useImperativeHandle(browserInputRef, () => (owner: string, screenshot?: File) => {
		const input = taRef.current;
		if (!ordinaryChat || !active || !ready || !sessionId || !hostId || owner !== activeConversationId + "/" + hostId ||
			!input || input.disabled || pendingSubmit.current || verifying || interactive?.panel || interactive?.review ||
			answering || privateCommand(input.value) || /^\s*[!/]/.test(input.value)) return false;
		if (screenshot) {
			if (!modelState?.model?.vision) return false;
			onAddImageFiles([screenshot]);
			input.focus({ preventScroll: true });
		} else {
			const prefix = t("browserDraft");
			if (!input.value.startsWith(prefix)) insertDraft(prefix, 0, 0);
			else input.focus({ preventScroll: true });
		}
		return true;
	});
	// Skills are slash commands. Leave the draft and its attachments in the
	// composer for review, including when switching from another workspace view.
	useImperativeHandle(skillInputRef, () => (command: string) => {
		const input = taRef.current;
		const isSkill = (name: string) => catalog.some(c => c.source === "skill" && c.name === name);
		if (!ordinaryChat || !ready || !activeConversationId || !input || input.disabled || pendingSubmit.current || verifying ||
			interactive?.panel || interactive?.review || answering || privateCommand(input.value) || !isSkill(command)) return false;
		const prefix = input.value.match(/^\/(\S+)(?:[ \t]|$)/);
		const draft = prefix && isSkill(prefix[1]) ? input.value.slice(prefix[0].length) : input.value;
		insertDraft(`/${command} ${draft}`, 0, input.value.length);
		if (document.activeElement !== input) requestAnimationFrame(() => { if (taRef.current === input) input.focus({ preventScroll: true }); });
		return true;
	});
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
	// Only an exact configured operator input may resume. Letters remain
	// ordinary answers while a question is active. Attachments always go through
	// the regular composer, never into a continuation.
	const shortcut = !modelState?.wiki && text.length === 1 && !!continueShortcuts?.includes(text)
		&& !(answering && text === "c") && !autoFile && !attachments.length;
	const submit = (queue = false, override?: string, replace = false) => {
		if (bashRunning) return;
		const operation = replace ? "abort_and_prompt" : shortcut && !queue && override === undefined ? "resume" : undefined;
		if (verifying) { onNotice("info", t("treeVerifying")); return; }
		const trimmed = (override ?? text).trim();
		const slash = /^\/([^\s]+)/u.exec(trimmed)?.[1];
		const command = slash ? slashCommands.find(c => c.name === slash)
			?? slashCommands.find(c => c.source === "builtin" && slash.startsWith(c.name + ":")) : undefined;
		const retainFiles = !modelState?.wiki && (command?.source === "extension" || command?.source === "builtin"
			|| !command && /^\/(?:btw|tree|fork)(?:\s|$)/.test(trimmed));
		const preset = command?.source === "builtin" && command.name === "modelpreset";
		const preserveDraft = preset && override !== undefined;
		const hasRawAttach = attachments.some((a) => a.imageData || a.fileData || a.audioRef || a.uploadPath);
		if (attachments.some(a => a.pasteState) || pendingSubmit.current || !connected || (!trimmed && !hasRawAttach)) return;
		if (wikiNeedsModel) { onManageModels(); return; }
		// An OMP command or alias always takes precedence.
		if (!command && trimmed === "/help") {
			picker.showHelp();
			setText("");
			taRef.current?.focus();
			return;
		}
		const args = command ? trimmed.slice(command.name.length + 1).replace(/^[:\s]+/, "") : "";
		if (ordinaryChat && command?.source === "builtin") {
			const outcome = workbench.run(command, args);
			if (outcome !== "pass") {
				if (outcome === "clear") setText("");
				if (outcome === "debug") insertDraft("/debug ", 0, text.length);
				return;
			}
		}
		if (!command && trimmed === "/copy" || command?.route === "workbench" && command.name === "copy") {
			const requestId = randomUuid();
			const target = args === "code" || args === "local" ? args : ["cmd","command"].includes(args) ? "cmd" : args ? "link" : undefined;
			copyRequest.current = { id: requestId, targeted: !!target };
			if (!send({ type: "omp_last_assistant", conversationId: activeConversationId, requestId, target })) {
				copyRequest.current = null;
				onNotice("error", t("slashCopyFailed"));
				return;
			}
			setText("");
			taRef.current?.focus();
			return;
		}
		if (interactive && (interactive.phase !== "ready" || interactive.panel || interactive.review)) {
			if (interactive.review && command?.route && command.name === "plan-review") {
				document.querySelector(".omp-plan-card")?.scrollIntoView({ block: "nearest" });
				setText("");
			} else onNotice("info", t(interactive.phase !== "ready" ? "ompSwitchingMode" : interactive.review ? "ompReviewHint" : "ompPanelHint"));
			return;
		}
		// Enter steers and Alt+Enter follows up. Replacement requires an explicit click.
		const selectedProject = wikiProject;
		const selectedReferences = wikiReferences ? [...wikiReferences] : [];
		const readAttachment = (id: string) => {
			const attachment = contextReader.current?.(id);
			const snapshot = attachment?.editorSnapshot;
			if (!attachment || !snapshot) { onNotice("error", t("currentFileUnavailable")); return null; }
			if (range) {
				if (range.source !== snapshot.text) {
					setExcerpt(null); setLimitReached(true); onNotice("error", t("wikiRangeChanged")); return null;
				}
				return { ...attachment, editorSnapshot: { ...snapshot, text: range.text, excerpt: { startLine: range.startLine, endLine: range.endLine } } };
			}
			if (!snapshotTooLarge(snapshot.text)) return attachment;
			const wikiRange = wikiReferences !== undefined && !/\.ipynb$/i.test(attachment.path);
			if (wikiRange) setLimitReached(true);
			onNotice("error", t(wikiRange ? "wikiRangeLimit" : /\.ipynb$/i.test(attachment.path) ? "nbLarge" : "currentFileTooLarge"));
			return null;
		};
		const deliverPrompt = () => {
			if (!mounted.current || (coordinator && !sendLease.current?.current())) return;
			// SDK images follow the text block. Put marked uploads first, in reading order,
			// and bind each in-text image reference to its actual SDK image ordinal.
			// A preset action never needs the unsent files in the composer.
			const files = preset ? [] : attachments;
			const pasted = files.filter(a => a.marker && trimmed.includes(a.marker))
				.sort((a, b) => trimmed.indexOf(a.marker!) - trimmed.indexOf(b.marker!));
			const ordered = [...pasted, ...files.filter(a => !pasted.includes(a))];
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
			if (autoFile && !retainFiles) {
				const snapshot = readAttachment(autoFile.id);
				if (!snapshot) return;
				if (!snapshot?.editorSnapshot || snapshot.path !== autoFile.path || snapshot.editorSnapshot.cwd !== autoFile.cwd) {
					onNotice("error", t("currentFileUnavailable"));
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
			if (send({ type: "prompt", operation, wikiProject: selectedProject ? { workspaceId: selectedProject.workspaceId, path: selectedProject.path } : undefined, target: sessionId ? { cwd, conversationId: activeConversationId, sessionId } : undefined, text: promptText, queue, requestId, attachments: outgoing })) {
				const receipt = { id: requestId, sessionId, conversation: activeConversationId, text: preserveDraft ? trimmed : text, queued: streaming, preserveDraft };
				pendingSubmit.current = { ...receipt, attachments: files };
				try { if (!privateCommand(receipt.text)) sessionStorage.setItem(pendingKey, JSON.stringify(receipt)); } catch { /* Live connection still tracks the receipt. */ }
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
		if (autoFile && !retainFiles) {
			// Check the selected scope before saving, then verify the same source again before delivery.
			const preview = readAttachment(autoFile.id);
			if (!preview) return;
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
		if (!draftMode && e.key === "Enter" && e.ctrlKey) {
			e.preventDefault();
			insertDraft("\n");
			return;
		}
		// Keep the existing chat shortcuts. In draft mode the textarea owns newlines.
		if (!draftMode && e.key === "Enter" && e.shiftKey) { e.preventDefault(); return; }
		if (picker.navigate(e)) return;
		if (e.key === "Escape") {
			// In a full-screen document overlay, Escape dismisses the panel
			// without discarding a draft or interrupting the current request.
			if (!draftMode && e.currentTarget.closest("[data-escape-to-document]")) return;
			e.preventDefault();
			e.stopPropagation();
			// Holding Escape to collapse the editor must not also clear its contents.
			if (e.repeat) return;
			if (draftMode) setMode("chat");
			else if (text) setText("");
			else if (bashRunning) send({ type: "omp_activity", conversationId: activeConversationId, action: "abort_bash" });
			else if (streaming) stop();
			return;
		}
		if (e.key === "Enter" && !e.shiftKey) {
			if (draftMode && !e.ctrlKey && !e.metaKey && !(streaming && e.altKey)) return;
			e.preventDefault();
			submit(streaming && e.altKey);
		}
	};

	const upload = () => fileInputRef.current?.click();
	const toggleMode = () => {
		setMode(draftMode ? "chat" : "draft");
		taRef.current?.focus({ preventScroll: true });
	};
	const renderDraftBar = (completion?: ReactNode) => (
		<div className="composer-draft-bar">
			{completion}
			<span className="composer-draft-count">{t("composerDraftCount", { count: draftCount })}</span>
			<span className="composer-draft-hint">{draftHint}</span>
			<button type="button" className="icon-btn" title={t("composerModeChat")} aria-label={t("composerModeChat")} onClick={toggleMode}><FiX /></button>
		</div>
	);
	// Both states use the same compact controls in the bottom toolbar.
	const hasDraftContent = Boolean(text.trim()) || attachments.some(a => a.imageData || a.fileData || a.audioRef || a.uploadPath);
	const pending = pendingSubmit.current;
	const submitted = pending && !pending.preserveDraft && pending.conversation === activeConversationId && pending.sessionId === sessionId && pending.text === text;
	const renderActions = () => (
		<div className="inputbox-actions">
			{(streaming || bashRunning) && <button type="button" className="btn composer-action stop" title={`${t("stopTask")} · Esc`} aria-label={t(bashRunning ? "ompAbortBash" : "stopTask")} onClick={bashRunning ? () => send({ type: "omp_activity", conversationId: activeConversationId, action: "abort_bash" }) : stop}><svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="4.5" y="4.5" width="11" height="11" rx="2" /></svg></button>}
			{!bashRunning && (!streaming || hasDraftContent) && <button type="button" className="btn composer-action send" title={shortcutHint} aria-describedby={shortcutId} aria-label={t(draftMode ? "composerDraftSend" : "sendTip")}
				disabled={!connected || verifying || attachments.some(a => a.pasteState) || !hasDraftContent}
				onClick={() => submit()}><FiArrowUp strokeWidth={3} aria-hidden="true" /></button>}
		</div>
	);

	const toolbar = (add?: ReactNode) => (
		<div className="input-tools">
			<div className="input-tools-left">
				{add ?? <button type="button" className="btn composer-attach" title={t("uploadFile")} aria-label={t("uploadFile")} disabled={!connected} onClick={upload}><FiPlus aria-hidden="true" /></button>}
				<ModelPicker
					state={modelState}
					separateEffort={ordinaryChat && !!ompReady && connected}
					models={models}
					accounts={interactive ? undefined : accounts} modelsLoading={modelsLoading}
					send={send}
					onManageModels={onManageModels}
					onOpenPresets={ordinaryChat && connected && ompReady && !streaming && !interactive?.panel && !interactive?.review &&
						slashCommands.some(c => c.name === "modelpreset" && c.source === "builtin" && !c.unavailable)
						? () => submit(false, "/modelpreset") : undefined}
					compact
				/>
				{ordinaryChat && ompReady && !available.plan && <button type="button" className="chip" disabled title={t("previewDisabled")} aria-label={"Plan · " + t("previewDisabled")}>Plan</button>}
				{ordinaryChat && ompReady && available.plan && <OmpModePicker key={activeConversationId} connected={connected} session={interactive} send={send}
					goal={!!hasGoal} streaming={streaming} conversationId={activeConversationId} notify={onNotice} />}
			</div>
			<div className="input-tools-right">
				<UsagePopover stats={stats} conversationId={activeConversationId} tokensPerSecond={tokensPerSecond} usageLimit={usageLimit} send={send} />
				{renderActions()}
			</div>
		</div>
	);
	const renderTools = (onAssociate?: () => void) => (
		<OmpComposerTools ready={!!ompReady && connected && !interactive}
			renderDraftBar={draftMode ? renderDraftBar : undefined}
			toolbar={ompReady ? toolbar : () => toolbar()} onModeChange={toggleMode}
			onUpload={upload} onAssociate={onAssociate}
		/>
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
			{ordinaryChat && workbench.modal}
			{picker.panel}
			<TreeDraftRestore conversationId={activeConversationId} active={active} text={text} replace={setText} restoreImages={images => onAddImageFiles(images.map((image, index) => {
				const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
				return new File([bytes], `recalled-${index}.${image.mimeType.split("/")[1] ?? "png"}`, { type: image.mimeType });
			}))} restoreAttachments={onRestoreAttachments} />
			{workingStatus && <div className="composer-working">{workingStatus}</div>}
			{pendingCount > 0 && <ComposerQueue key={activeConversationId + streaming} queue={queue} activeConversationId={activeConversationId}
				send={send} pendingCount={pendingCount} connected={connected} />}
			{answering && <div className="question-answer-bar" role="group" aria-label={t("questionSend")}>
				<strong>{t("questionSelected", { n: answeredCount, total: choices.length })}</strong>
				{unanswered.length > 0 && <span>{t("questionPending", { ids: unanswered.slice(0, 3).join("、") + (unanswered.length > 3 ? "…" : "") })}</span>}
				<button type="button" className={`question-accept${accepted ? " accepted" : ""}`} onClick={() => acceptRecommended(answering.key)}>{t(accepted ? "questionAcceptedAll" : "questionAcceptAll")}</button>
				<button type="button" className="question-send" disabled={!connected || answeredCount === 0} onClick={() => submit(false, composeAnswers(answering.questions, questionState.answers, text, questionState.custom))}>{t("questionSend")}</button>
			</div>}
			{wikiProject && <div className="wiki-reference-chips"><button title={wikiProject.path} onClick={onRemoveWikiProject}><span>{wikiProject.workspaceName} / {wikiProject.name}</span><span aria-hidden="true">×</span></button></div>}
			{wikiReferences && wikiReferences.length > 0 && <div className="wiki-reference-chips">{wikiReferences.filter(path => path !== autoFile?.path).map(path => <button key={path} title={path} aria-label={`${t("removeAttachment")} ${path}`} onClick={() => onRemoveWikiReference?.(path)}><span>{path.split("/").at(-1)}</span><span aria-hidden="true">×</span></button>)}</div>}
			<div className={`inputbox chat-composer${ordinaryChat ? " main-composer" : ""}${hasDraftContent ? " has-draft" : ""}`} data-input-mode={ordinaryChat ? mode : undefined}>
				{active && <ComposerScene />}
			{bashRunning ? <div className="composer-receipt-status" role="status">{t("ompBashBusy")}</div>
				: shortcut ? <div className="composer-receipt-status" role="status">{t(streaming ? "ompInterruptAndContinue" : "ompShortcut")}</div>
				: streaming && !interactive && !modelState?.wiki && wikiReferences === undefined && hasDraftContent && !/^[!/]/.test(text.trimStart()) &&
					<div className="omp-replace"><button type="button" className="queue-item-action" disabled={!connected || verifying || !!pendingSubmit.current || attachments.some(a => a.pasteState)}
						onClick={() => submit(false, undefined, true)}>{t("ompReplace")}</button></div>}
			{receiptWarning && <div className="composer-receipt-status" role="status"><FiInfo aria-hidden="true" /> {t(receiptWarning === "unknown" ? "promptReceiptUnknown" : "promptReceiptAcceptedElsewhere")}</div>}
			{wikiReferences !== undefined && autoFile && (autoFile.oversize || limitReached || range) &&
				<WikiSnapshotRange key={autoFile.id} id={autoFile.id} disabled={!connected || !!pending}
					read={() => contextReader.current?.(autoFile.id)?.editorSnapshot?.text} selection={range} onSelect={setExcerpt} />}
				<ComposerAttachments attachments={attachments} autoFile={autoFile}
					dismiss={autoFile && wikiReferences === undefined ? () => setDismissed(previous => ({ ...previous, [activeConversationId]: autoFile.id })) : undefined}
					remove={a => {
						if (a.marker) setText(value => value.replaceAll(a.marker!, ""));
						onRemoveAttachment(a.key ?? a.path);
					}} />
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
					<textarea
						ref={taRef}
						className="chat-prompt-field"
						data-submitted={submitted || undefined}
						aria-label={t(draftMode ? "composerDraftPlaceholder" : ordinaryChat ? "composerPlaceholder" : "composerWikiPlaceholder")}
						aria-describedby={connected ? shortcutId : undefined}
						aria-autocomplete="list" aria-controls={picker.controls} aria-activedescendant={picker.selected}
						onSelect={e => picker.setCursor(e.currentTarget.selectionStart)}
						value={text}
						rows={1}
						placeholder={t(!connected && !draftOnly ? "placeholderConnecting" : interactive?.panel ? "ompPanelHint" : interactive?.review ? "ompReviewHint" : streaming && silentActivity ? "placeholderModelSilent" : !streaming && answering ? "questionPlaceholder" : draftMode ? "composerDraftPlaceholder" : ordinaryChat ? "composerPlaceholder" : "composerWikiPlaceholder")}
						disabled={!connected && !draftOnly}
						onChange={e => {
							setText(e.currentTarget.value);
							picker.setCursor(e.currentTarget.selectionStart);
						}}
						onKeyDown={onKeyDown}
						onPaste={onPaste}
					/>
				</div>
				{wikiNeedsModel ? <p className="composer-model-warning wiki-model-warning" role="status">
					<FiAlertCircle aria-hidden="true" /><span>{t("wikiModelRequired")}</span>
					<button type="button" onClick={() => onManageModels()}>{t("wikiConfigureModel")}</button>
				</p> : modelUnavailable && <p className="composer-model-warning" role="status"><FiAlertCircle aria-hidden="true" />{t("modelUnavailableSelectAnother")}</p>}
				{ordinaryChat && modelState?.model && !modelState.model.audio &&
					attachments.some(a => a.audioRef || a.mimeType?.startsWith("audio/") || uploadAudioType(a.name)) &&
					<p className="composer-model-warning" role="status"><FiAlertCircle aria-hidden="true" />{t("audioFileOnly")}</p>}
				{/* Keep the toolbar mounted while the native runtime starts.
				    Changing its owner must still dispose voice and SSH state. */}
				{active && ordinaryChat ? (
					<RemoteNodePicker hostId={hostId ?? ""} key={`${activeConversationId}:${sessionId}`}
						cwd={cwd} conversationId={activeConversationId} sessionId={sessionId ?? ""}
						ready={!!remoteNode && !!hostId && !!sessionId && !!ompReady && connected}
						revision={remoteNode?.revision} onOpenWorkbench={remoteNode?.onOpenWorkbench}>
						{renderTools}
					</RemoteNodePicker>
				) : <>
					{draftMode && renderDraftBar()}
					{toolbar()}
				</>}
			</div>
			{connected && <p className="visually-hidden composer-shortcuts" id={shortcutId}>{shortcutHint}</p>}
		</div>
	);
});
