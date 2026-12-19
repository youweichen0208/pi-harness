import { BrandWordmark } from "./BrandWordmark";
import { openSessionTree } from "../tree-events";
import { conversationDisplayTitle } from "../conversation-display-title";
import { projectDisplayName, selectedProjectWorkspace, subscribeProjectWorkspace } from "../project-workspaces";
import { skillAwarePreview } from "../skill-block";

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
	FiActivity, FiBookOpen, FiCheck, FiCode, FiFeather, FiCpu,
	FiSidebar,
	FiFolder,
	FiMoreHorizontal,
	FiChevronDown,
	FiGitBranch,
	FiGlobe,
	FiMenu,
	FiServer,
	FiMessageSquare,
	FiSearch,
	FiPlus,
	FiSettings,
	FiSliders,
	FiTerminal,
	FiCheckSquare,
} from "react-icons/fi";
import { useChanges } from "../changes-context";
import { LuFileDiff, LuPuzzle, LuSparkles } from "react-icons/lu";
import { desktopAPI } from "../desktop";
import type { ChatState } from "../use-chat";
import type { ClientMessage } from "../types";
import { Dropdown, DropdownItem } from "./Dropdown";
import type { ToolKind } from "./WorkspaceTools";
import { ModelPicker } from "./ModelPicker";
import { SoundSettingsPanel } from "./SoundSettings";
import { openActivity } from "../activity-links";
import { DesktopWindowControls } from "./DesktopWindowControls";
import type { SoundKind, SoundSettings } from "../sounds";
import { useI18n, type Locale } from "../i18n";

// Keep the working surface and panel toggles one click away. The other
// workspaces are always discoverable in More and move into the row when active.
const secondary = ["knowledge", "notes", "playground", "plugins", "skills"];

interface TopBarProps {
	contentMode: "workspace" | "notes" | "playground";
	onNavigate: (target: "notes" | "playground" | "knowledge") => void;
	onBrowser?: () => void;
	browserOpen?: boolean;
	leftCollapsed?: boolean;
	filesOpen: boolean;
	tasksOpen: boolean;
	gitChangeCount: number;
	chat: ChatState;
	send: (msg: ClientMessage) => boolean;
	view: "chat" | "wiki" | "nodes";
	onViewChange: (view: "chat" | "wiki" | "nodes") => void;
	tool: ToolKind | null;
	onOpenPanel: (side: "left" | "right" | "tasks" | ToolKind, action?: "open") => void;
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
	filesOpen,
	tasksOpen,
	gitChangeCount,
	chat,
	send,
	view,
	tool,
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
	const [settingsOpen, setSettingsOpen] = useState(false);
	const showFileActions = view !== "nodes";
	useEffect(() => setSettingsOpen(false), [view, contentMode]);
	const selected = useSyncExternalStore(subscribeProjectWorkspace, selectedProjectWorkspace);
	const groups = chat.projectWorkspaces?.workspaces;
	const group = groups?.find(item => item.id === selected) ?? groups?.[0];
	const projectName = chat.state?.cwd ? projectDisplayName(chat.state.cwd, group, t("rootDir")) : "";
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
	const [overflow, setOverflow] = useState<string[]>([]);
	const navRef = useRef<HTMLElement>(null);
	const session = chat.state?.conversationId === chat.activeConversationId ? chat.state : null;
	const live = session && chat.conversations.find(item => item.id === session.conversationId && item.cwd === session.cwd);
	const saved = session && chat.sessions.find(item => item.path === (session.sessionFile ?? session.conversationId));
	const preview = saved?.name || (session?.messages.length ? skillAwarePreview(live?.title || saved?.firstMessage || "") : "");
	const title = preview
		? conversationDisplayTitle(preview, saved?.firstMessage, saved?.name, live?.messageCount ?? saved?.messageCount ?? 0, locale)
		: t("currentConversation");
	const changes = useChanges();
	const reviewing = !!changes?.open && contentMode === "workspace" && view === "chat" && !browserOpen;
	const reviewUnavailable = !reviewing && (notGitRepo || !chat.ready || !session);
	const gitDescriptionId = useId();
	const gitDescription = notGitRepo ? t("notGitRepoShort") : gitChangeCount > 0 ? t("fileChangesCount", { n: gitChangeCount }) : "";
	const hasBrowser = !!onBrowser;
	const destinations = [
		{ id: "chat", label: t("chat"), icon: <FiMessageSquare />, active: contentMode === "workspace" && view === "chat" && !browserOpen && !reviewing, action: () => { changes?.set({ open: false }); onViewChange("chat"); } },
		{ id: "knowledge", label: t("knowledgeLibrary"), icon: <FiBookOpen />, active: false, action: () => onNavigate("knowledge") },
		{ id: "plugins", label: t("navPlugins"), icon: <LuPuzzle />, active: false, action: () => onOpenPanel("plugins") },
		{ id: "skills", label: "Skills", icon: <LuSparkles />, active: false, action: () => onOpenPanel("skills") },
		{ id: "playground", label: t("notesPlayground"), icon: <FiCode />, active: contentMode === "playground", action: () => onNavigate("playground") },
		{ id: "notes", label: t("notesTitle"), icon: <FiFeather />, active: contentMode === "notes", action: () => onNavigate("notes") },
	];
	const tools = [
		{ id: "terminal", label: t("terminal"), icon: <FiTerminal />, active: false, action: () => onOpenPanel("terminal") },
		{ id: "review", label: t("scmTab"), icon: <LuFileDiff />, active: reviewing, action: () => {
			if (reviewing) { changes?.set({ open: false }); return; }
			if (reviewUnavailable) return;
			if (view !== "chat" || contentMode !== "workspace" || browserOpen) onViewChange("chat");
			changes?.set({ open: true, scope: "work", list: false, selected: "" });
		} },
		{ id: "nodes", label: t("nodes"), icon: <FiServer />, active: contentMode === "workspace" && view === "nodes", action: () => onViewChange("nodes") },
		...(onBrowser ? [{ id: "browser", label: t("embeddedBrowser"), icon: <FiGlobe />, active: contentMode === "workspace" && browserOpen, action: onBrowser }] : []),
	];
	const entries = [...destinations, ...tools];
	const inMore = (entry: typeof entries[number]) => !entry.active && secondary.includes(entry.id);
	const menuEntries = [
		...entries.filter(entry => overflow.includes(entry.id) && !entry.active),
		...entries.filter(inMore).sort((a, b) => secondary.indexOf(a.id) - secondary.indexOf(b.id)),
	];
	useLayoutEffect(() => {
		const nav = navRef.current;
		const host = nav?.parentElement;
		if (!nav || !host) return;
		const measure = () => {
			const available = host.getBoundingClientRect().width;
			if (!available) return;
			// Measure the shortcuts against usable space after the breadcrumb,
			// including the Review count, pointer size and desktop window controls.
			nav.setAttribute("data-measuring", "");
			nav.removeAttribute("data-density");
			const more = nav.querySelector<HTMLElement>(".nav-more")!;
			if (nav.getBoundingClientRect().width > available) nav.dataset.density = "icons";
			let total = nav.getBoundingClientRect().width;
			const removed: string[] = [];
			if (total > available) {
				const gap = parseFloat(getComputedStyle(nav).columnGap) || 0;
				const priority = ["chat", "terminal", "review", "browser", "nodes"];
				const candidates = Array.from(nav.querySelectorAll<HTMLButtonElement>(":scope > [data-nav-id]:not([aria-current], [data-secondary], .workspace-tasks-toggle)"));
				const rank = (button: HTMLButtonElement) => {
					if (button === document.activeElement) return -1;
					const index = priority.indexOf(button.dataset.navId!);
					return index < 0 ? priority.length : index;
				};
				for (const button of candidates.sort((a, b) => rank(b) - rank(a))) {
					if (total <= available) break;
					total -= button.getBoundingClientRect().width + gap;
					removed.push(button.dataset.navId!);
					if (button === document.activeElement) more.focus();
				}
			}
			// A keyboard-focused item may move from More back into the row.
			const focused = nav.querySelector<HTMLElement>(".dd-item:focus [data-entry]")?.dataset.entry;
			if (focused && !secondary.includes(focused) && !removed.includes(focused)) more.focus();
			nav.removeAttribute("data-measuring");
			setOverflow(previous => previous.length === removed.length && previous.every((id, i) => id === removed[i]) ? previous : removed);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(host);
		document.fonts.addEventListener("loadingdone", measure);
		measure();
		return () => {
			observer.disconnect();
			document.fonts.removeEventListener("loadingdone", measure);
		};
	}, [locale, view, contentMode, gitChangeCount, notGitRepo, hasBrowser, browserOpen, reviewing, tasksOpen, filesOpen, tool]);
	const gitCount = !notGitRepo && gitChangeCount > 0 && <em className="tab-change-count" aria-hidden="true">{gitChangeCount}</em>;
	const navButton = (entry: typeof entries[number]) => (
		<button
			key={entry.id}
			data-nav-id={entry.id}
			data-secondary={inMore(entry) || undefined}
			hidden={inMore(entry) || (!entry.active && overflow.includes(entry.id))}
			type="button"
			aria-label={entry.label}
			aria-controls={entry.id === tool ? "workspace-tool-panel" : undefined}
			aria-expanded={entry.id === "review" ? reviewing : ["plugins", "skills", "terminal"].includes(entry.id) ? tool === entry.id : undefined}
			aria-describedby={entry.id === "review" && gitDescription ? gitDescriptionId : undefined}
			data-tip={entry.id === "review" && gitDescription ? `${entry.label} · ${gitDescription}` : entry.label}
			aria-disabled={entry.id === "review" && reviewUnavailable ? true : undefined}
			aria-current={entry.active ? "page" : undefined}
			className={`${destinations.includes(entry) ? "nav-destination" : "nav-tool"}${entry.active ? " active" : ""}`}
			onClick={entry.action}
		>
			{entry.icon}
			<span className="nav-label">{entry.label}</span>
			{entry.id === "review" && gitCount}
		</button>
	);
	const openPiTui = () => { if (chat.state) send({ type: "pi_tui", conversationId: chat.state.conversationId, action: "open" }); };
	const settingsMenu = (
		<div className="topbar-more">
			<Dropdown
				trigger={
					<>
						<FiSettings aria-hidden="true" />
						<span className="nav-label">{t("settings")}</span>
					</>
				}
				keyboardNavigation
				triggerClassName="nav-settings"
				triggerTitle={t("settings")}
				open={settingsOpen}
				onOpenChange={setSettingsOpen}
				menuClassName="workspace-settings-menu"
			>
				<DropdownItem
					onClick={() => {
						setSettingsOpen(false);
						onOpenSettings();
					}}
				>
					<FiSettings aria-hidden="true" /><span className="workspace-menu-label">{t("allSettings")}</span>
				</DropdownItem>
				{chat.ready && chat.state?.runtime && <DropdownItem onClick={() => { setSettingsOpen(false); onManageModels(); }}>
					<FiCpu aria-hidden="true" /><span className="workspace-menu-label" data-action="models">{t("modelSetup")}</span>
				</DropdownItem>}
				<div className="dd-header workspace-menu-section">{t("quickActions")}</div>
				{chat.state?.runtime?.ready && !chat.state.wiki && <DropdownItem title="Pi TUI" onClick={() => { setSettingsOpen(false); openPiTui(); }}><FiTerminal aria-hidden="true" /><span className="workspace-menu-label">Pi TUI</span></DropdownItem>}
				{session?.activity && !session.wiki && <DropdownItem onClick={() => { setSettingsOpen(false); openActivity(session.conversationId, "session"); }}>
					<FiSliders aria-hidden="true" /><span className="workspace-menu-label" data-action="session">{t("activitySession")}</span>
				</DropdownItem>}
				{chat.ready && session && <DropdownItem onClick={() => { setSettingsOpen(false); onOpenPanel("requests", "open"); }}>
					<FiActivity aria-hidden="true" /><span className="workspace-menu-label" data-action="requests">{t("requestMonitorTitle")}</span>
				</DropdownItem>}
				<DropdownItem onClick={() => { setSettingsOpen(false); onOpenPanel("tasks", "open"); }}><FiCheckSquare aria-hidden="true" /><span className="workspace-menu-label" data-action="tasks">{t("openTasks")}</span></DropdownItem>
				{showFileActions && <DropdownItem onClick={() => { setSettingsOpen(false); onOpenPanel("right", "open"); }}><FiFolder aria-hidden="true" /><span className="workspace-menu-label" data-action="files">{t("openFiles")}</span></DropdownItem>}
				<DropdownItem onClick={() => { setSettingsOpen(false); openSessionTree(); }}><FiGitBranch aria-hidden="true" /><span className="workspace-menu-label">{t("treeTitle")}</span></DropdownItem>
				<DropdownItem
					onClick={() => {
						setSettingsOpen(false);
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

			{view !== "nodes" && <button type="button" className="project-panel-toggle" title={t(leftCollapsed ? "expandProjects" : "collapseProjects")} aria-label={t(leftCollapsed ? "expandProjects" : "collapseProjects")} aria-expanded={!leftCollapsed} onClick={() => onOpenPanel("left")}><FiSidebar /></button>}
			<button type="button" className="topbar-search" title={t("searchGlobalTip")} aria-label={t("searchGlobal")} onClick={onOpenGlobalSearch}>
				<FiSearch aria-hidden="true" />
			</button>
			<div className="header-location">
				{projectName && view !== "nodes" && <>
					<span className="header-project" title={chat.state?.cwd} dir="auto">{projectName}</span>
					<i className="header-location-separator" aria-hidden="true">/</i>
				</>}
				{contentMode === "workspace" && view === "chat" ? (
					<button type="button" className="conversation-title-button" title={`${title} · ${t("treeTitle")}`}
						aria-label={`${title} · ${t("treeTitle")}`} onClick={openSessionTree}>
						<strong dir="auto">{title}</strong>
						<FiChevronDown className="conversation-title-chevron" aria-hidden="true" />
					</button>
				) : <strong>{entries.find(entry => entry.active)?.label}</strong>}
			</div>
			<div className="topbar-actions">
				<div className="panel-tab-bar">
					<nav
						className="unified-nav"
						ref={navRef}
						aria-label={t("viewSwitch")}
						data-more-active={menuEntries.some(entry => entry.id === tool) || undefined}
						onBlur={event => {
							const menu = event.target.closest(".dropdown");
							if (menu && event.relatedTarget && !menu.contains(event.relatedTarget)) {
								if (menu.closest(".topbar-more")) setSettingsOpen(false);
								else setNavOpen(false);
							}
						}}
					>
						{entries.map(navButton)}
						<Dropdown
							keyboardNavigation
							trigger={<><FiMoreHorizontal aria-hidden="true" /><span className="visually-hidden">{t("more")}</span></>}
							triggerTitle={t("more")}
							triggerClassName="nav-more"
							menuClassName="nav-more-menu"
							open={navOpen}
							onOpenChange={setNavOpen}
						>
							{menuEntries.map(entry => (
								<DropdownItem
									key={entry.id}
									disabled={entry.id === "review" && reviewUnavailable}
									title={entry.id === "review" ? gitDescription : undefined}
									onClick={() => {
										navRef.current?.querySelector<HTMLButtonElement>(".nav-more")?.focus();
										setNavOpen(false);
										entry.action();
									}}
								>
									{entry.icon}
									<span className="nav-menu-label" data-entry={entry.id}>{entry.label}</span>
									{entry.id === "review" && gitCount}
									{entry.id === tool && <FiCheck aria-hidden="true" />}
								</DropdownItem>
							))}
						</Dropdown>
						<button type="button" className="workspace-tasks-toggle" data-nav-id="trace" aria-label={t("workspaceTasks")} data-tip={t("workspaceTasks")} aria-controls="workspace-task-details" aria-expanded={tasksOpen} onClick={() => onOpenPanel("tasks")}>
							<FiCheckSquare aria-hidden="true" />
							<span className="nav-label">{t("workspaceTasks")}</span>
						</button>
						{showFileActions && <button type="button" className="workspace-files-toggle" aria-label={t("workspaceFiles")} data-tip={t("workspaceFiles")} aria-controls="agent-files-pane" aria-expanded={filesOpen} onClick={() => onOpenPanel("right")}>
							<FiFolder aria-hidden="true" />
							<span className="nav-label">{t("workspaceFiles")}</span>
						</button>}
						{settingsMenu}
					</nav>
					{gitDescription && <span id={gitDescriptionId} hidden>{gitDescription}</span>}
				</div>
				{/* Legacy desktop controls are hidden in the unified workspace. */}
				<div className="topbar-desktop">
					{chat.state?.runtime?.ready && !chat.state.wiki && <button type="button" className="chip" onClick={openPiTui} title="Pi TUI"><FiTerminal /><span>Pi TUI</span></button>}
					<ModelPicker
						state={chat.state ? { conversationId: chat.state.conversationId, runSettings: chat.state.runSettings, thinkingStatus: chat.state.thinkingStatus, model: chat.state.model } : null}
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
			</div>
			<DesktopWindowControls />
		</header>
	);
}
