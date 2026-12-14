import { BrandWordmark } from "./BrandWordmark";
import { openSessionTree } from "../tree-events";

import { createPortal } from "react-dom";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
	FiBookOpen, FiCode, FiFeather,
	FiSidebar,
	FiFolder,
	FiMoreHorizontal,
	FiChevronDown,
	FiGitBranch,
	FiGlobe,
	FiMenu,
	FiShare2,
	FiMessageSquare,
	FiSearch,
	FiPlus,
	FiSettings,
	FiTerminal,
	FiCheckSquare,
} from "react-icons/fi";
import { LuPuzzle } from "react-icons/lu";
import { desktopAPI } from "../desktop";
import type { ChatState } from "../use-chat";
import type { ClientMessage, CommandDef } from "../types";
import { Dropdown, DropdownItem } from "./Dropdown";
import { ModelPicker } from "./ModelPicker";
import { SoundSettingsPanel } from "./SoundSettings";
import { DesktopWindowControls } from "./DesktopWindowControls";
import type { SoundKind, SoundSettings } from "../sounds";
import { useI18n, type Locale } from "../i18n";

interface TopBarProps {
	contentMode: "workspace" | "notes" | "playground";
	onNavigate: (target: "notes" | "playground" | "knowledge") => void;
	onBrowser?: () => void;
	browserOpen?: boolean;
	leftCollapsed?: boolean;
	/** Desktop navigation-locked views (terminal/git): suppress the inline settings
	 *  dropdown fallback so it doesn't read as an extra tab. Mobile keeps its ⋯. */
	hideSettingsFallback?: boolean;
	filesOpen?: boolean;
	tasksOpen?: boolean;
	gitChangeCount: number;
	chat: ChatState;
	send: (msg: ClientMessage) => boolean;
	/** Minimal terminal-tab bridge (same shape SCMPanel uses) — updates run there. */
	terminal: {
		create: (meta: {
			id: string;
			workspaceId: string;
			title: string;
			cwd: string;
			cols: number;
			rows: number;
			running: boolean;
			exitCode: number | null;
			command?: CommandDef;
		}) => void;
		restart: (id: string) => void;
	};
	view: "chat" | "wiki" | "terminal" | "git" | "nodes" | `plugin:${string}`;
	onViewChange: (view: "chat" | "wiki" | "terminal" | "git" | "nodes" | `plugin:${string}`) => void;
	/** Installed optional plugins (<dataDir>/plugins) — one view tab each. */
	plugins: { id: string; name: string; icon?: string; description?: string; error?: string }[];
	onOpenPanel: (side: "left" | "right" | "tasks") => void;
	/** Open the custom model config panel. */
	onManageModels: () => void;
	/** Open the settings panel (system prompt / skills / extensions / presets). */
	onOpenSettings: () => void;
	/** Open the global search panel (sessions / projects / workspace files). */
	onOpenGlobalSearch: () => void;
	/** Sound notification settings + change handler (owned by App). */
	sound: SoundSettings;
	onSoundChange: (settings: SoundSettings) => void;
	onSoundPreview: (kind: SoundKind) => void;
}

export function TopBar({
	contentMode, onNavigate,
	onBrowser,
	browserOpen = false,
	leftCollapsed = false,
	hideSettingsFallback = false,
	filesOpen = false,
	tasksOpen = false,
	gitChangeCount,
	chat,
	send,
	view,
	plugins,
	onViewChange,
	onOpenPanel,
	onManageModels,
	onOpenSettings,
	onOpenGlobalSearch,
	sound,
	onSoundChange,
	onSoundPreview,
}: TopBarProps) {
	const { locale, setLocale, t } = useI18n();
	const [langOpen, setLangOpen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);
	const [menuHost, setMenuHost] = useState<HTMLElement | null>(null);
	useEffect(() => {
		setMenuHost(!leftCollapsed ? document.getElementById("sidebar-settings-slot") : null);
		if (view === "nodes") setMoreOpen(false);
	}, [view, leftCollapsed]);
	const projectName = chat.state?.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
	const notGitRepo = chat.gitBranch?.cwd === chat.state?.cwd && !!chat.gitBranch?.notRepo;
	const LANGUAGES: { value: Locale; label: string }[] = [
		{ value: "zh", label: t("langZh") },
		{ value: "en", label: t("langEn") },
	];

	const connLabel = chat.ready
		? t("connected")
		: chat.status === "closed"
			? t("reconnecting")
			: t("connecting");
	const connClass = chat.ready ? "ok" : "busy";

	const [navOpen, setNavOpen] = useState(false);
	const [hidden, setHidden] = useState<string[]>([]);
	const navRef = useRef<HTMLElement>(null);
	const gitDescriptionId = useId();
	const gitDescription = notGitRepo ? t("notGitRepoShort") : gitChangeCount > 0 ? t("fileChangesCount", { n: gitChangeCount }) : "";
	const hasBrowser = !!onBrowser;
	const destinations = [
		{ id: "chat", label: t("chat"), icon: <FiMessageSquare />, active: contentMode === "workspace" && view === "chat" && !browserOpen, action: () => onViewChange("chat") },
		{ id: "knowledge", label: t("knowledgeLibrary"), icon: <FiBookOpen />, active: false, action: () => onNavigate("knowledge") },
		{ id: "playground", label: t("notesPlayground"), icon: <FiCode />, active: contentMode === "playground", action: () => onNavigate("playground") },
		{ id: "notes", label: t("notesTitle"), icon: <FiFeather />, active: contentMode === "notes", action: () => onNavigate("notes") },
	];
	const tools = [
		{ id: "terminal", label: t("terminal"), icon: <FiTerminal />, active: contentMode === "workspace" && view === "terminal", action: () => onViewChange("terminal") },
		{ id: "git", label: t("scmTab"), icon: <FiGitBranch />, active: contentMode === "workspace" && view === "git", action: () => { if (!notGitRepo) onViewChange("git"); } },
		{ id: "nodes", label: t("nodes"), icon: <FiShare2 />, active: contentMode === "workspace" && view === "nodes", action: () => onViewChange("nodes") },
		...(onBrowser ? [{ id: "browser", label: t("embeddedBrowser"), icon: <FiGlobe />, active: contentMode === "workspace" && browserOpen, action: onBrowser }] : []),
		...plugins.map(p => ({ id: `plugin:${p.id}`, label: p.name, icon: p.icon ? <span className="nav-plugin-icon" aria-hidden="true">{p.icon}</span> : <LuPuzzle />, active: contentMode === "workspace" && view === `plugin:${p.id}`, action: () => onViewChange(`plugin:${p.id}`) })),
	];
	const entries = [...destinations, ...tools];
	useLayoutEffect(() => {
		const nav = navRef.current;
		const host = nav?.parentElement;
		if (!nav || !host) return;
		const measure = () => {
			const available = host.getBoundingClientRect().width;
			if (!available) return;
			// Tighten spacing before hiding labels. Only overflow commands once the
			// icon row no longer fits the actual font, badge and pointer sizes.
			nav.setAttribute("data-measuring", "");
			nav.removeAttribute("data-density");
			const gap = parseFloat(getComputedStyle(nav).columnGap) || 0;
			const cost = (element: Element) => element.getBoundingClientRect().width + gap;
			const more = nav.querySelector<HTMLElement>(":scope > .dropdown")!;
			const moreWidth = cost(more);
			let total = nav.getBoundingClientRect().width;
			for (const density of ["tight", "icons"]) {
				if (total - moreWidth <= available) break;
				nav.dataset.density = density;
				total = nav.getBoundingClientRect().width;
			}
			const removed: string[] = [];
			if (total - moreWidth > available) {
				const priority = ["chat", "terminal", "git", "knowledge", "playground", "notes", "browser", "nodes"];
				const candidates = Array.from(nav.querySelectorAll<HTMLButtonElement>(":scope > [data-nav-id]:not([aria-current], [aria-expanded])"));
				const rank = (button: HTMLButtonElement) => {
					if (button === document.activeElement) return -1;
					const index = priority.indexOf(button.dataset.navId!);
					return index < 0 ? priority.length : index;
				};
				for (const button of candidates.sort((a, b) => rank(b) - rank(a))) {
					if (total <= available) break;
					total -= cost(button);
					removed.push(button.dataset.navId!);
					if (button === document.activeElement) more.querySelector("button")?.focus();
				}
			}
			if (more.contains(document.activeElement)) {
				// A focused menu item can return to the row before More itself disappears.
				const focusedId = more.querySelector<HTMLElement>(".dd-item:focus [data-entry]")?.dataset.entry;
				if (!removed.length) nav.querySelector<HTMLButtonElement>("[aria-current=page]")?.focus();
				else if (focusedId && !removed.includes(focusedId)) more.querySelector("button")?.focus();
			}
			nav.removeAttribute("data-measuring");
			if (!removed.length) setNavOpen(false);
			setHidden(previous => previous.length === removed.length && previous.every((id, i) => id === removed[i]) ? previous : removed);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(host);
		document.fonts.addEventListener("loadingdone", measure);
		measure();
		return () => {
			observer.disconnect();
			document.fonts.removeEventListener("loadingdone", measure);
		};
	}, [locale, view, contentMode, gitChangeCount, notGitRepo, plugins, hasBrowser, browserOpen]);
	const gitCount = !notGitRepo && gitChangeCount > 0 && <em className="tab-change-count" aria-hidden="true">{gitChangeCount}</em>;
	const navButton = (entry: typeof entries[number]) => (
		<button
			key={entry.id}
			data-nav-id={entry.id}
			hidden={hidden.includes(entry.id)}
			type="button"
			aria-label={entry.label}
			aria-describedby={entry.id === "git" && gitDescription ? gitDescriptionId : undefined}
			data-tip={entry.id === "git" && gitDescription ? `${entry.label} · ${gitDescription}` : entry.label}
			aria-disabled={entry.id === "git" && notGitRepo ? true : undefined}
			aria-current={entry.active ? "page" : undefined}
			className={`${destinations.includes(entry) ? "nav-destination" : "nav-tool"}${entry.active ? " active" : ""}`}
			onClick={entry.action}
		>
			{entry.icon}
			<span className="nav-label">{entry.label}</span>
			{entry.id === "git" && gitCount}
		</button>
	);
	const openOmpTui = () => { if (chat.state) send({ type: "omp_tui", conversationId: chat.state.conversationId, action: "open" }); };
	const settingsMenu = (
				<div className="topbar-more">
					<Dropdown
						trigger={
							<>
								<FiSettings aria-hidden="true" />
								<span className="chip-sub">{t("settings")}</span>
							</>
						}
						open={moreOpen}
						onOpenChange={setMoreOpen}
						menuClassName="workspace-settings-menu"
					>
						<DropdownItem
							onClick={() => {
								setMoreOpen(false);
								onOpenSettings();
							}}
						>
							<FiSettings aria-hidden="true" /><span className="workspace-menu-label">{t("allSettings")}</span>
						</DropdownItem>
						<div className="dd-header workspace-menu-section">{t("quickActions")}</div>
						{chat.state?.omp?.ready && !chat.state.wiki && <DropdownItem onClick={() => { setMoreOpen(false); openOmpTui(); }}><FiTerminal aria-hidden="true" /><span className="workspace-menu-label">OMP TUI</span></DropdownItem>}
						<DropdownItem onClick={() => { setMoreOpen(false); onOpenPanel("right"); }}><FiFolder aria-hidden="true" /><span className="workspace-menu-label">{t("openFiles")}</span></DropdownItem>
						<DropdownItem onClick={() => { setMoreOpen(false); openSessionTree(); }}><FiGitBranch aria-hidden="true" /><span className="workspace-menu-label">{t("treeTitle")}</span></DropdownItem>
						<DropdownItem
							onClick={() => {
								setMoreOpen(false);
								onOpenGlobalSearch();
							}}
						>
							<FiSearch aria-hidden="true" /><span className="workspace-menu-label">{t("searchGlobal")}</span>
						</DropdownItem>
						<SoundSettingsPanel
							settings={sound}
							onChange={onSoundChange}
							onPreview={onSoundPreview}
						/>
						<div className="dd-header">{t("language")}</div>
						{LANGUAGES.map((l) => (
							<DropdownItem
								key={l.value}
								active={locale === l.value}
								onClick={() => setLocale(l.value)}
							>
								{l.label}
							</DropdownItem>
						))}
					</Dropdown>
				</div>
	);
	return (
		<header className="topbar" >
			<div className="brand">
				<button
					type="button"
					className="panel-toggle"
					title={t("openHistory")}
					onClick={() => onOpenPanel("left")}
				>
					<FiMenu />
				</button>
				<BrandWordmark className="brand-name" />
				{desktopAPI && (
					<span className="desktop-window-title" title={chat.state?.cwd ?? ""}>
						<BrandWordmark /> <span className="desktop-title-separator">/</span> {projectName || t("desktopWorkspace")}
					</span>
				)}
				<span className={`conn-dot ${connClass}`} title={connLabel} />
				<span className="conn-label">{connLabel}</span>
			</div>

			{view !== "nodes" && view !== "terminal" && view !== "git" && <button type="button" className="project-panel-toggle" title={t(leftCollapsed ? "expandProjects" : "collapseProjects")} aria-label={t(leftCollapsed ? "expandProjects" : "collapseProjects")} aria-expanded={!leftCollapsed} onClick={() => onOpenPanel("left")}><FiSidebar /></button>}
			<div className="header-location">{contentMode === "workspace" && view === "chat" ? <button type="button" className="conversation-title-button" title={t("treeTitle")} aria-label={`${t("currentConversation")} · ${t("treeTitle")}`} onClick={() => openSessionTree()}><strong>{t("currentConversation")}</strong><FiChevronDown className="conversation-title-chevron" aria-hidden="true" /></button> : <strong>{entries.find(e => e.active)?.label}</strong>}</div>
			<div className="topbar-actions">
				<div className="panel-tab-bar">
					<nav
						className="unified-nav"
						ref={navRef}
						aria-label={t("viewSwitch")}
						data-overflow={hidden.length > 0 || undefined}
						onBlur={event => {
							const menu = event.target.closest(".dropdown");
							if (menu && event.relatedTarget && !menu.contains(event.relatedTarget)) setNavOpen(false);
						}}
					>
						{destinations.map(navButton)}
						<span className="nav-divider" aria-hidden="true" />
						{tools.map(navButton)}
						<Dropdown
							keyboardNavigation
							trigger={<><FiMoreHorizontal aria-hidden="true" /><span className="visually-hidden">{t("more")}</span></>}
							triggerTitle={t("more")}
							triggerClassName="nav-more"
							open={navOpen}
							onOpenChange={setNavOpen}
						>
							{entries.filter(entry => hidden.includes(entry.id)).map(entry => (
								<DropdownItem
									key={entry.id}
									disabled={entry.id === "git" && notGitRepo}
									title={entry.id === "git" ? gitDescription : entry.id.startsWith("plugin:") ? entry.label : undefined}
									onClick={() => {
										navRef.current?.querySelector<HTMLButtonElement>(".nav-more")?.focus();
										setNavOpen(false);
										entry.action();
									}}
								>
									{entry.icon}
									<span className="nav-menu-label" data-entry={entry.id}>{entry.label}</span>
									{entry.id === "git" && gitCount}
								</DropdownItem>
							))}
						</Dropdown>
						<button type="button" className="workspace-tasks-toggle" data-nav-id="trace" aria-label={t("rightPanelTask")} data-tip={t("rightPanelTask")} aria-expanded={tasksOpen} onClick={() => onOpenPanel("tasks")}>
							<FiCheckSquare aria-hidden="true" />
							<span className="nav-label">{t("rightPanelTask")}</span>
						</button>
						<button type="button" className="workspace-files-toggle" aria-label={t("workspaceFiles")} data-tip={t("workspaceFiles")} aria-expanded={filesOpen} onClick={() => onOpenPanel("right")}>
							<FiFolder aria-hidden="true" />
							<span className="nav-label">{t("workspaceFiles")}</span>
						</button>
					</nav>
					{gitDescription && <span id={gitDescriptionId} hidden>{gitDescription}</span>}
				</div>
				{/* Desktop toolbar — hidden on mobile (model controls move into the
				    input row; sound/lang fold into "⋯" below). Update-check and
				    GitHub link live only inside the "⋯" panel now, on both
				    desktop and mobile — no separate top-level chips for them. */}
				<div className="topbar-desktop">
					{chat.state?.omp?.ready && !chat.state.wiki && <button type="button" className="chip" onClick={openOmpTui} title="OMP TUI"><FiTerminal /><span>OMP TUI</span></button>}
					<ModelPicker
						state={chat.state ? { conversationId: chat.state.conversationId, runSettings: chat.state.runSettings, thinkingStatus: chat.state.thinkingStatus, model: chat.state.model, routedModel: chat.state.routedModel } : null}
						models={chat.models}
						accounts={chat.accounts} modelsLoading={chat.modelsLoading}
						send={send}
						onManageModels={onManageModels}
					/>

					<button
						type="button"
						className="chip"
						title={t("settingsTitle")}
						onClick={onOpenSettings}
					>
						<FiSettings />
						<span className="chip-sub">{t("settings")}</span>
					</button>

					<Dropdown
						trigger={
							<>
								<FiGlobe />
								<span className="chip-sub">
									{locale === "zh" ? t("langZh") : "EN"}
								</span>
							</>
						}
						open={langOpen}
						onOpenChange={setLangOpen}
					>
						<div className="dd-header">{t("language")}</div>
						{LANGUAGES.map((l) => (
							<DropdownItem
								key={l.value}
								active={locale === l.value}
								onClick={() => {
									setLocale(l.value);
									setLangOpen(false);
								}}
							>
								{l.label}
							</DropdownItem>
						))}
					</Dropdown>

				</div>

				<button
					type="button"
					className="chip newchat"
					data-tip={t("newChatTip")}
					onClick={() => send({ type: "new_chat" })}
				>
					<FiPlus />
					<span>{t("newChat")}</span>
				</button>

				{/* Mobile "⋯" panel — folds sound / language. On navigation-locked
				    views (terminal/git) the sidebar is gone; do NOT fall back to rendering
				    the labeled settings dropdown into the view-switch row (it reads as an
				    extra tab). Settings stays in the sidebar on chat. */}
				{view !== "nodes" && (menuHost ? createPortal(settingsMenu, menuHost) : hideSettingsFallback ? null : settingsMenu)}

			</div>
			<DesktopWindowControls />
		</header>
	);
}
