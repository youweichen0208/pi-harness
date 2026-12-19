import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FiX } from "react-icons/fi";
import type { ServerMessage, SlashCommandInfo, SlashSubcommand } from "../types";
import type { ChatInputProps } from "./ChatInput";
import { useChanges } from "../changes-context";
import { useT } from "../i18n";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import { randomUuid } from "../uuid";

type Preview = Extract<ServerMessage, { type: "pi_last_assistant_result" }>;
type Dialog = "resume" | "hotkeys" | "login" | "link";
type Props = Pick<ChatInputProps, "activeConversationId" | "accounts" | "sessions" | "sessionFile" | "interactive" |
	"streaming" | "slashCommands" | "send" | "onManageModels" | "onRuntimeSettings" | "onNotice" | "ready" |
	"onShowRequests" | "onExportRequests">;

// Only add commands implemented by this client. The active Pi session
// owns all extension, template and skill names, including collisions.
const clientCommands = {
	new: "newChat", resume: "piResume", copy: "copy", git: "fileViewChanges",
	login: "piChooseProvider", logout: "piLogout", setup: "modelMenuManage",
	settings: "settings", hotkeys: "piKeys", open: "piOpenLink",
	requests: "requestMonitorTitle", "trace-export": "rmExportJson",
} as const;
const normalOnly = new Set(["tree", "fork", "setup", "login", "logout", "export", "reload"]);
const noArgs = new Set(["new", "resume", "tree", "fork", "hotkeys", "git", "settings", "reload", "requests", "trace-export"]);
const title = { resume: "piResume", hotkeys: "piKeys", login: "piChooseProvider", link: "piOpenLink" } as const;

export function privateCommand(text: string) {
	return /^\s*\/(?:secrets|join|collab|login)(?:[\s:]|$)/i.test(text);
}

export function useWorkbenchCommands(props: Props) {
	const { activeConversationId: conversationId, interactive, streaming, slashCommands, accounts, send, ready, onNotice } = props;
	const t = useT();
	const changes = useChanges();
	const [dialog, setDialog] = useState<Dialog>();
	const [preview, setPreview] = useState<Preview>();
	const pending = useRef<string>();
	const commands = useMemo(() => {
		const catalog = [...slashCommands];
		for (const [name, key] of Object.entries(clientCommands)) {
			if (catalog.some(c => c.name === name)) continue;
			catalog.push({ name, source: "builtin", route: "workbench", description: t(key) });
		}
		return catalog.map(c => {
			if (c.source !== "builtin") return c;
			let unavailable: SlashSubcommand["unavailable"] = c.unavailable;
			if (interactive && normalOnly.has(c.name)) unavailable = "normal";
			else if (streaming && ["login", "logout", "reload"].includes(c.name)) unavailable = "settle";
			return unavailable ? { ...c, unavailable } : c;
		});
	}, [slashCommands, interactive, streaming, t]);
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
		window.addEventListener("pi_last_assistant_result", onPreview);
		return () => window.removeEventListener("pi_last_assistant_result", onPreview);
	}, [conversationId, ready]);
	const showLink = useCallback(() => {
		const requestId = randomUuid();
		if (!send({ type: "pi_last_assistant", conversationId, requestId, target: "link" })) return false;
		pending.current = requestId;
		setPreview(undefined);
		setDialog("link");
		return true;
	}, [send, conversationId]);
	function run(command: SlashCommandInfo, args: string): "keep" | "clear" | "pass" {
		const name = command.canonical ?? command.name;
		const verb = args.split(/\s+/, 1)[0];
		const limit = command.unavailable ?? command.subcommands?.find(s => s.name === verb)?.unavailable;
		const warn = (text: string) => { onNotice("warning", text); return "keep" as const; };
		const result = (ok: boolean) => ok ? "clear" as const : warn(t("piActionFailed"));
		const usage = () => warn(t("piUnknownArgs", { name }));
		if (limit) return warn(t(`slashLimit_${limit}`));
		if (!command.route) return "pass";
		if (args && noArgs.has(name)) return usage();
		switch (name) {
			case "new": return result(send({ type: "new_chat" }));
			case "resume":
				if (!send({ type: "list_sessions" })) return result(false);
				setDialog("resume"); return "clear";
			case "copy":
				if (args && !["code","cmd","command","url","link"].includes(args)) return usage();
				return "pass";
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
			case "settings": props.onRuntimeSettings?.(); return "clear";
			case "hotkeys": setDialog("hotkeys"); return "clear";
			case "open":
				if (args && !["url","link"].includes(args)) return usage();
				return result(showLink());
			case "requests":
				if (!props.onShowRequests) return warn(t("slashLimit_inactive"));
				props.onShowRequests(); return "clear";
			case "trace-export":
				if (!props.onExportRequests) return warn(t("slashLimit_inactive"));
				props.onExportRequests(); return "clear";
		}
		return "pass";
	}
	const modal = dialog && <CommandDialog {...props} dialog={dialog} preview={preview}
		close={() => { pending.current = undefined; setDialog(undefined); setPreview(undefined); }} />;
	return { commands, run, modal };
}

function CommandDialog({ dialog, close, preview, sessions, accounts, send, activeConversationId, sessionFile, onManageModels }: Props & {
	dialog: Dialog; close(): void; preview?: Preview;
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
		<section className="modal pi-command-dialog" role="dialog" aria-modal="true" aria-labelledby="command-dialog-title" tabIndex={-1} ref={ref}>
			<div className="modal-head"><h2 id="command-dialog-title">{t(title[dialog])}</h2>
				<button type="button" className="icon-btn" aria-label={t("close")} onClick={close}><FiX /></button>
			</div>
			<div className="modal-body">
				{dialog === "hotkeys" && <><p>{t("composerShortcutHint")}</p>
					<p><kbd>Alt+Enter</kbd> {t("piKeyQueue")}</p>
					<p><kbd>⌘/Ctrl+D</kbd> {t("piKeyChanges")}</p><p><kbd>Esc</kbd> {t("piKeyEscape")}</p></>}
				{dialog === "resume" && <>
					<input type="search" aria-label={t("piResume")} value={query} onChange={e => setQuery(e.target.value)} />
					{chats?.length ? chats.map(s => <button className="btn" type="button" key={s.path} onClick={() => {
						if (send({ type: "switch_session", path: s.path })) close();
					}}>{s.name || s.firstMessage || t("newChat")} · {new Date(s.modified).toLocaleString()}</button>) : <p>{t("piNoOtherChats")}</p>}
				</>}
				{dialog === "login" && <>
					{providers?.length ? providers.map(a => <button className="btn" type="button" key={a.provider} onClick={() => {
						if (send({ type: "login_provider", provider: a.provider, conversationId: activeConversationId })) close();
					}}>{a.name}</button>) : <p>{t("piNoLogin")}</p>}
					<button type="button" className="btn" onClick={() => { close(); onManageModels(); }}>{t("modelMenuManage")}</button>
				</>}
				{dialog === "link" && (!preview ? t("loading") : preview.text ? <a href={preview.text} target="_blank" rel="noopener noreferrer">{preview.text}</a> : t("piNoLinks"))}
			</div>
		</section>
	</div>, document.body);
}
