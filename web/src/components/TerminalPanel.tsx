import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FiChevronLeft, FiChevronRight, FiPlus, FiTerminal, FiX } from "react-icons/fi";
import type { ChatState, TerminalMeta } from "../use-chat";
import type { ClientMessage } from "../types";
import { randomUuid } from "../uuid";
import { TermXterm } from "./TermXterm";
import { useT } from "../i18n";

export interface TerminalPanelProps {
	actions: ReactNode;
	focusRequest?: { id: string };
	active: boolean;
	chat: ChatState;
	send: (msg: ClientMessage) => boolean;
	terminal: {
		create: (meta: TerminalMeta) => void;
		close: (id: string) => void;
		register: (
			workspaceId: string,
			id: string,
			writer: { write(data: string): void; dispose(): void },
		) => () => void;
		restart: (id: string) => void;
	};
}

/** Inline rename: Enter/blur commits, Escape cancels. */
function TabRenameInput({ value, label, hint, onSubmit, onCancel }: { value: string; label: string; hint: string; onSubmit: (next: string) => void; onCancel: () => void }) {
	const [text, setText] = useState(value);
	const finished = useRef(false);
	const inputRef = useRef<HTMLInputElement>(null);
	// Focus + select explicitly: the tab strip re-renders whenever terminal_list
	// arrives, and autoFocus alone does not reliably keep the caret in the field.
	useEffect(() => {
		inputRef.current?.focus();
		inputRef.current?.select();
	}, []);
	const finish = (commit: boolean) => {
		if (finished.current) return;
		finished.current = true;
		const tab = inputRef.current?.closest(".term-tab");
		const next = text.trim();
		if (commit && next && next !== value) onSubmit(next);
		else onCancel();
		// Return keyboard users to the tab. A click elsewhere owns its focus.
		requestAnimationFrame(() => {
			if (document.activeElement === document.body) tab?.querySelector<HTMLButtonElement>(".term-tab-main")?.focus();
		});
	};
	return (
		<form className="term-tab-rename" onSubmit={(event) => { event.preventDefault(); finish(true); }}>
			{/* biome-ignore lint/a11y/noAutofocus: opened by an explicit double-click / F2 */}
			<input
				ref={inputRef}
				autoFocus
				value={text}
				maxLength={80}
				aria-label={label}
				aria-description={hint}
				title={hint}
				onBlur={() => finish(true)}
				placeholder={label}
				onChange={(event) => setText(event.target.value)}
				onFocus={(event) => event.currentTarget.select()}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.keyCode === 229) { if (event.key === "Enter") event.preventDefault(); return; }
					if (event.key === "Enter") { event.preventDefault(); finish(true); }
					if (event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						finish(false);
					}
				}}
			/>
		</form>
	);
}

/** The primary sidebar owns project selection. A tab always belongs to
 * the canonical workspace supplied by the server, even when its path differs. */
export function TerminalPanel({ chat, send, terminal, active, focusRequest, actions }: TerminalPanelProps) {
	const t = useT();
	const workspaceCwd = chat.state?.cwd ?? "";
	const workspaceId = chat.state?.workspaceId;
	const [activeId, setActiveId] = useState<string | null>(() => chat.terminals.at(-1)?.id ?? null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const focusedRequest = useRef<typeof focusRequest>();
	const strip = useRef<HTMLDivElement>(null);
	const [overflow, setOverflow] = useState({ before: false, after: false });

	useEffect(() => {
		if (!chat.terminals.some(tab => tab.id === activeId)) setActiveId(chat.terminals.at(-1)?.id ?? null);
		if (renamingId && !chat.terminals.some(tab => tab.id === renamingId)) setRenamingId(null);
	}, [chat.terminals, activeId, renamingId]);

	useEffect(() => {
		if (!focusRequest || focusedRequest.current === focusRequest || !chat.terminals.some(item => item.id === focusRequest.id)) return;
		focusedRequest.current = focusRequest;
		setActiveId(focusRequest.id);
	}, [focusRequest, chat.terminals]);

	useLayoutEffect(() => {
		const tabs = strip.current;
		if (!active || !tabs) return;
		const measure = () => {
			const before = tabs.scrollLeft > 1;
			const after = tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 1;
			setOverflow(prev => prev.before === before && prev.after === after ? prev : { before, after });
		};
		const observer = new ResizeObserver(measure);
		observer.observe(tabs);
		observer.observe(tabs.firstElementChild!);
		tabs.addEventListener("scroll", measure);
		measure();
		return () => { observer.disconnect(); tabs.removeEventListener("scroll", measure); };
	}, [active]);

	const overflowing = overflow.before || overflow.after;
	useLayoutEffect(() => {
		if (!active) return;
		strip.current?.querySelector(renamingId ? ".renaming" : ".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [active, activeId, renamingId, overflowing]);

	const openShell = () => {
		if (!active || !chat.ready || !workspaceId || !workspaceCwd) return;
		const id = randomUuid();
		terminal.create({
			id, workspaceId, cwd: workspaceCwd, title: t("terminalTitle", { n: chat.terminals.length + 1 }),
			cols: 80, rows: 24, running: true, exitCode: null,
		});
		setActiveId(id);
	};
	const closeTab = (id: string) => {
		const tab = chat.terminals.find(item => item.id === id);
		if (!tab || !send({ type: "terminal_kill", terminalId: id, workspaceId: tab.workspaceId })) return;
		terminal.close(id);
		if (activeId === id) setActiveId(chat.terminals.filter(item => item.id !== id).at(-1)?.id ?? null);
	};
	const commitRename = (id: string, title: string) => {
		const tab = chat.terminals.find(item => item.id === id);
		setRenamingId(null);
		if (!tab || tab.title === title) return;
		send({ type: "terminal_rename", terminalId: id, title, workspaceId: tab.workspaceId });
	};
	const scroll = (direction: number) => {
		const tabs = strip.current;
		if (tabs) tabs.scrollBy({ left: direction * Math.max(72, tabs.clientWidth - 30) });
	};
	const scrollTab = (previous: boolean) => {
		const label = t(previous ? "earlierTerminals" : "laterTerminals");
		return <button className="tool-panel-action" type="button" aria-label={label} title={label}
			disabled={previous ? !overflow.before : !overflow.after} onClick={() => scroll(previous ? -1 : 1)}>
			{previous ? <FiChevronLeft /> : <FiChevronRight />}
		</button>;
	};

	return <section className="terminal-view" aria-label={t("builtinTerminal")}>
		<div className="term-tabs-block" role="group" aria-label={t("terminal")}>
			{overflowing && scrollTab(true)}
			<div className="term-tab-strip" ref={strip}>
				<div className="term-tab-track">
					{chat.terminals.length === 0 && <span className="term-tab-placeholder"><FiTerminal />{t("terminal")}</span>}
					{chat.terminals.map(tab => {
						// PTY metadata uses the server's default label even in an English UI.
						const sequence = !tab.command && /^终端 ([1-9]\d*)$/.exec(tab.title);
						const title = sequence ? t("terminalTitle", { n: sequence[1] }) : tab.title;
						const status = tab.running ? t("terminalConnected") : t("exited", { code: tab.exitCode === null ? "" : ` ${tab.exitCode}` });
						return <div key={tab.id} className={`term-tab ${tab.id === activeId ? "active" : ""} ${renamingId === tab.id ? "renaming" : ""}`}>
							{renamingId === tab.id ? (
								<TabRenameInput value={title} label={t("terminalRename")} hint={t("terminalRenameKeys")}
									onSubmit={next => commitRename(tab.id, next)} onCancel={() => setRenamingId(null)} />
							) : (
								<button type="button" className="term-tab-main" aria-pressed={tab.id === activeId}
									aria-label={`${title} · ${status}`} aria-keyshortcuts="F2"
									title={`${tab.cwd}${tab.command ? `\n> ${tab.command.command}` : ""}\n${title} · ${status}\n${t("terminalRenameHint")}`}
									onClick={() => {
										setActiveId(tab.id);
										if (tab.id === activeId) strip.current?.closest(".terminal-view")?.querySelector<HTMLTextAreaElement>(".term-xterm:not(.hidden) textarea")?.focus();
									}}
									onDoubleClick={() => setRenamingId(tab.id)}
									onKeyDown={event => {
										if (event.key === "F2") { event.preventDefault(); setRenamingId(tab.id); }
									}}>
									<span className={`term-tab-dot ${tab.running ? "run" : "exit"}`} title={status} />
									<span className="term-tab-title">{title}</span>
									{!tab.running && <span className="term-tab-exit">{status}</span>}
								</button>
							)}
							{renamingId !== tab.id && <button type="button" className="term-tab-close" title={t("closeTerminal")}
								aria-label={`${t("closeTerminal")} · ${title}`} onClick={() => closeTab(tab.id)}><FiX /></button>}
						</div>;
					})}
				</div>
			</div>
			{overflowing && scrollTab(false)}
			<button type="button" className="term-new-row panel-new tool-panel-action" title={workspaceCwd ? `${t("newTerminal")} · ${workspaceCwd}` : t("newTerminal")}
				aria-label={t("newTerminal")} disabled={!active || !chat.ready || !workspaceCwd || !workspaceId} onClick={openShell}><FiPlus /></button>
			{actions}
		</div>
		<div className="term-main" onKeyDown={event => {
			// Shell shortcuts (Ctrl+D, Ctrl+K, Escape, etc.) belong to the PTY.
			event.stopPropagation();
		}}>
			{chat.terminals.length === 0 ? (
				<div className="term-empty">
					<FiTerminal className="term-empty-icon" />
					<div className="term-empty-title">{t("noTerminal")}</div>
					<div className="term-empty-sub">{t(workspaceCwd ? "termEmptySub" : "terminalChooseProject")}</div>
				</div>
			) : chat.terminals.map(tab => (
				<TermXterm key={`${tab.workspaceId}:${tab.id}`} workspaceId={tab.workspaceId} terminalId={tab.id}
					cols={tab.cols} rows={tab.rows} createShell={tab.createShell} cwd={tab.cwd} active={active && tab.id === activeId}
					send={send} register={terminal.register} />
			))}
		</div>
	</section>;
}
