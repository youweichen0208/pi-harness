import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FiX } from "react-icons/fi";
import type { ServerMessage, SlashCommandInfo, SlashSubcommand } from "../types";
import type { ChatInputProps } from "./ChatInput";
import { useChanges } from "../changes-context";
import { useT } from "../i18n";
import { emitTreeResponse } from "../tree-events";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import { randomUuid } from "../uuid";
import { effortCommand } from "../slash-completion";

type Preview = Extract<ServerMessage, { type: "omp_session_preview_result" }>;
type Dialog = "resume" | "hotkeys" | "login" | "local" | "link";
type Props = Pick<ChatInputProps, "activeConversationId" | "accounts" | "sessions" | "sessionFile" | "interactive" | "hasGoal" |
	"modelState" | "streaming" | "slashCommands" | "send" | "onManageModels" | "onImageSettings" | "onNotice" | "desktopAudio" | "webRtcAudio" | "ready">;

const normalOnly = new Set(["tree","branch","fork","live","delete","clear","setup","login","logout","move","wt","handoff","fresh","export"]);
const noArgs = new Set(["new","resume","delete","tree","branch","hotkeys","git","settings","clear","live","hub","plan-review","pause","agents","extensions","leave"]);
const title = { resume: "ompResume", hotkeys: "ompKeys", login: "ompChooseProvider", local: "ompLocalFiles", link: "ompOpenLink" } as const;

export function privateCommand(text: string) {
	return /^\s*\/(?:secrets|join|collab|login)(?:[\s:]|$)/i.test(text);
}

export function useWorkbenchCommands(props: Props) {
	const { activeConversationId: conversationId, interactive, streaming, slashCommands, hasGoal, accounts, modelState, send, ready, onNotice } = props;
	const t = useT();
	const changes = useChanges();
	const startLive = useRef<() => boolean>(null);
	const [dialog, setDialog] = useState<Dialog>();
	const [preview, setPreview] = useState<Preview>();
	const pending = useRef<string>();
	const levels = modelState?.availableThinkingLevels;
	const audio = !!(props.desktopAudio || props.webRtcAudio && typeof RTCPeerConnection !== "undefined" && navigator.mediaDevices?.getUserMedia);
	const commands = useMemo(() => slashCommands.map(c => {
		const name = c.canonical ?? c.name;
		if (!c.route) {
			if (c.source !== "builtin") return c;
			if (interactive && normalOnly.has(name)) return { ...c, unavailable: "normal" as const };
			if (name === "session" && (interactive || streaming)) {
				const unavailable = interactive ? "normal" as const : "settle" as const;
				return { ...c, subcommands: c.subcommands?.map(s => s.name === "delete" ? { ...s, unavailable } : s) };
			}
			if (name === "effort") return effortCommand(c, levels);
			return c;
		}
		let unavailable: SlashSubcommand["unavailable"] = c.unavailable;
		if (name === "plan-review" && !interactive?.modes.plan) unavailable = "review";
		else if (interactive && normalOnly.has(name)) unavailable = "normal";
		else if (!interactive && streaming && (c.route === "interactive" || ["delete","clear","login","logout"].includes(name))) unavailable = "settle";
		else if (name === "live" && !audio) unavailable = "audio";
		else if (name === "goal" || name === "guided-goal") {
			if (interactive?.modes.plan || interactive?.modes.precise || interactive?.modes.vibe) unavailable = "inactive";
		} else if (name === "plan" || name === "precise" || name === "vibe") {
			const modes = interactive?.modes;
			if (!modes?.[name] && (hasGoal || modes?.goal || modes?.plan || modes?.precise || modes?.vibe)) unavailable = "inactive";
		}
		return unavailable ? { ...c, unavailable } : c;
	}), [slashCommands, levels, interactive, streaming, hasGoal, audio]);
	useEffect(() => {
		setDialog(undefined);
		setPreview(undefined);
		pending.current = undefined;
		const onPreview = (event: Event) => {
			const result = (event as CustomEvent<Preview>).detail;
			if (result.conversationId !== conversationId || result.requestId !== pending.current) return;
			pending.current = undefined;
			setPreview(result);
		};
		window.addEventListener("omp_session_preview_result", onPreview);
		return () => window.removeEventListener("omp_session_preview_result", onPreview);
	}, [conversationId, ready]);
	const showPreview = useCallback((kind: "link" | "local", name?: string) => {
		const requestId = randomUuid();
		if (!send({ type: "omp_session_preview", conversationId, requestId, kind, name })) return false;
		pending.current = requestId;
		setPreview(undefined);
		setDialog(kind);
		return true;
	}, [send, conversationId]);
	useEffect(() => {
		const open = (event: Event) => {
			const detail = (event as CustomEvent<{ conversationId: string; name: string }>).detail;
			if (ready && detail.conversationId === conversationId) showPreview("local", detail.name);
		};
		window.addEventListener("pi:preview-session-file", open);
		return () => window.removeEventListener("pi:preview-session-file", open);
	}, [ready, conversationId, showPreview]);

	function run(command: SlashCommandInfo, args: string): "keep" | "clear" | "pass" | "debug" {
		const name = command.canonical ?? command.name;
		const verb = args.split(/\s+/, 1)[0];
		const limit = command.unavailable ?? command.subcommands?.find(s => s.name === verb)?.unavailable;
		const warn = (text: string) => { onNotice("warning", text); return "keep" as const; };
		const result = (ok: boolean) => ok ? "clear" as const : warn(t("ompActionFailed"));
		const usage = () => warn(t("ompUnknownArgs", { name }));
		if (limit) return warn(t(`slashLimit_${limit}`));
		if (!command.route && name !== "session") return "pass";
		if (args && noArgs.has(name)) return usage();
		switch (name) {
			case "new": return result(send({ type: "new_chat" }));
			case "resume":
				if (!send({ type: "list_sessions" })) return result(false);
				setDialog("resume"); return "clear";
			case "session":
			case "delete":
				if (name === "session" && args !== "delete") return verb === "delete" ? usage() : "pass";
				if (!window.confirm(t("deleteSession") + "?")) return "keep";
				return result(send({ type: "delete_session", path: conversationId }));
			case "copy":
				if (args && !["code","cmd","command","url","link","local"].includes(args)) return usage();
				return "pass";
			case "branch": emitTreeResponse({ type: "tree_open", conversationId, mode: "fork" }); return "clear";
			case "git":
				if (!changes) return warn(t("slashLimit_inactive"));
				changes.set({ open: true, list: false, scope: "work", selected: "" }); return "clear";
			case "login":
				if (!args) { setDialog("login"); return "clear"; }
				if (!accounts?.some(a => a.enabled && a.provider === args)) return usage();
				return result(send({ type: "login_provider", provider: args, conversationId }));
			case "logout":
				if (args && !accounts?.some(a => a.loggedIn && a.provider === args)) return usage();
				props.onManageModels(args || undefined); return "clear";
			case "setup":
				if (args && args !== "providers") return usage();
				props.onManageModels(); return "clear";
			case "settings": props.onImageSettings?.(); return "clear";
			case "hotkeys": setDialog("hotkeys"); return "clear";
			case "live": return result(startLive.current?.() ?? false);
			case "open":
				if (args && !["url","link"].includes(args)) return usage();
				return result(showPreview("link"));
			case "local": return result(showPreview("local", args || undefined));
			case "debug": if (!args) return "debug"; break;
			case "join": if (!args) return usage(); break;
		}
		const confirmation = name === "plan" && !args && interactive?.modes.plan ? t("ompLeavePlan") :
			name === "clear" ? t("ompClearConfirm") :
			name === "collab" && !["list","stop","status"].includes(verb) ? t(verb === "view" ? "ompShareView" : "ompShareConfirm") :
			name === "join" ? t("ompJoinConfirm") :
			name === "goal" && verb === "drop" ? t("ompEndGoal") :
			["skills install","skills update","skills forget","secrets rm","debug clear-cache","schedule cancel"].includes(name + " " + verb)
				? t("ompConfirmCommands", { name: name + " " + verb }) : undefined;
		return confirmation && !window.confirm(confirmation) ? "keep" : "pass";
	}
	const modal = dialog && <CommandDialog {...props} dialog={dialog} preview={preview}
		close={() => { pending.current = undefined; setDialog(undefined); setPreview(undefined); }} view={name => showPreview("local", name)} />;
	return { commands, run, modal, startLive };
}

function CommandDialog({ dialog, close, preview, view, sessions, accounts, send, activeConversationId, sessionFile, onManageModels }: Props & {
	dialog: Dialog; close(): void; preview?: Preview; view(name?: string): void;
}) {
	const ref = useDialogFocus<HTMLElement>();
	const t = useT();
	const [query, setQuery] = useState("");
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && isTopDialog(ref.current)) { event.stopPropagation(); close(); }
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [close, ref]);
	const chats = sessions?.filter(s => s.path !== sessionFile && s.path !== activeConversationId &&
		(s.name || s.firstMessage || t("newChat")).toLowerCase().includes(query.trim().toLowerCase()));
	const providers = accounts?.filter(a => a.enabled && !a.loggedIn);
	return createPortal(<div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) close(); }}>
		<section className="modal omp-command-dialog" role="dialog" aria-modal="true" aria-labelledby="command-dialog-title" tabIndex={-1} ref={ref}>
			<div className="modal-head"><h2 id="command-dialog-title">{t(title[dialog])}</h2>
				<button type="button" className="icon-btn" aria-label={t("close")} onClick={close}><FiX /></button>
			</div>
			<div className="modal-body">
				{dialog === "hotkeys" && <><p>{t("composerShortcutHint")}</p>
					<p><kbd>Alt+Enter</kbd> {t("ompKeyQueue")}</p><p><kbd>↑</kbd> {t("ompKeyRecall")}</p>
					<p><kbd>⌘/Ctrl+D</kbd> {t("ompKeyChanges")}</p><p><kbd>Esc</kbd> {t("ompKeyEscape")}</p></>}
				{dialog === "resume" && <>
					<input type="search" aria-label={t("ompResume")} value={query} onChange={e => setQuery(e.target.value)} />
					{chats?.length ? chats.map(s => <button className="btn" type="button" key={s.path} onClick={() => {
						if (send({ type: "switch_session", path: s.path })) close();
					}}>{s.name || s.firstMessage || t("newChat")} · {new Date(s.modified).toLocaleString()}</button>) : <p>{t("ompNoOtherChats")}</p>}
				</>}
				{dialog === "login" && <>
					{providers?.length ? providers.map(a => <button className="btn" type="button" key={a.provider} onClick={() => {
						if (send({ type: "login_provider", provider: a.provider, conversationId: activeConversationId })) close();
					}}>{a.name}</button>) : <p>{t("ompNoLogin")}</p>}
					<button type="button" className="btn" onClick={() => { close(); onManageModels(); }}>{t("modelMenuManage")}</button>
				</>}
				{dialog === "link" && (!preview ? t("loading") : preview.link ? <a href={preview.link} target="_blank" rel="noopener noreferrer">{preview.link}</a> : t("ompNoLinks"))}
				{dialog === "local" && (!preview ? t("loading") : preview.files ? preview.files.length ?
					preview.files.map(name => <button type="button" className="btn" key={name} onClick={() => view(name)}>{name}</button>) : t("ompLocalEmpty")
					: <><button type="button" className="btn" onClick={() => view()}>‹ {t("ompLocalFiles")}</button>
						{preview.unavailable ? <p role="alert">{t("ompPreviewFailed")}</p> : <><strong>{preview.name}</strong><pre>{preview.text}</pre></>}</>)}
			</div>
		</section>
	</div>, document.body);
}
