import { BrandWordmark } from "./BrandWordmark";
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
	FiCheck,
	FiChevronDown,
	FiMoreHorizontal,
	FiFolder,
	FiFolderMinus,
	FiEdit2,
	FiTrash2,
	FiX,
} from "react-icons/fi";
import { LuBookPlus, LuFolderPlus } from "react-icons/lu";
import { TbFolderPlus } from "react-icons/tb";
import type {
	ConversationSummary,
	DirBrowse,
	ProjectSummary,
	ProjectWorkspaceCatalog,
	ProjectWorkspaceAction,
	ServerMessage,
	ClientMessage,
	SessionSummary,
} from "../types";
import { projectPathHint, workspaceProjects, selectedProjectWorkspace, selectProjectWorkspace, PROJECT_WORKSPACE_SELECTION_EVENT } from "../project-workspaces";
import { useDialogFocus } from "../use-dialog-focus";
import { randomUuid } from "../uuid";
import { FolderPickerModal } from "./FolderPickerModal";
import type { ConnStatus } from "../use-chat";
import { skillAwarePreview } from "../skill-block";
import { conversationDisplayTitle } from "../conversation-display-title";
import { useI18n } from "../i18n";
import { ProjectBook } from "./ProjectBook";
import { WorkspaceBook } from "./WorkspaceBook";

function WorkspaceStart({ project = false, disabled, onClick }: { project?: boolean; disabled: boolean; onClick: () => void }) {
	const { t } = useI18n();
	const Icon = project ? LuFolderPlus : LuBookPlus;
	const hintId = useId();
	return <div className={project ? "workspace-welcome project-welcome" : "workspace-welcome"}>
		<button type="button" className="workspace-start-create" disabled={disabled} onClick={onClick}
			aria-haspopup="dialog" title={project ? t("projectStartHint") : undefined} aria-describedby={project ? undefined : hintId}>
			<span>{t(project ? "workspaceAddFolder" : "workspaceNew")}</span>
			<Icon aria-hidden="true" />
		</button>
		{!project && <small className="workspace-start-hint" id={hintId}>{t("workspaceStartHint")}</small>}
	</div>;
}

/** 行内「更多」菜单。侧栏的滚动容器（workspace-directory / workspace-list）
 *  会把比面板宽的菜单裁掉（左半边被剪），所以用 portal 挂到 app 根节点，
 *  按触发按钮的视口坐标 fixed 定位，并在视口内收边/上下翻转。 */
function LpMenuPopover({ menuKey, className = "", children, point }: { menuKey: string; className?: string; children: ReactNode; point?: { x: number; y: number } }) {
	const ref = useRef<HTMLDivElement>(null);
	const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
	useLayoutEffect(() => {
		const place = () => {
			const anchor = document.querySelector<HTMLElement>(`.lp-menu-zone[data-menu-key="${CSS.escape(menuKey)}"] .lp-menu-trigger`);
			const el = ref.current;
			if ((!anchor && !point) || !el) return;
			const rect = anchor?.getBoundingClientRect();
			const width = el.offsetWidth;
			const height = el.offsetHeight;
			const left = Math.max(8, Math.min(point ? point.x : rect!.right - width, window.innerWidth - width - 8));
			let top = point ? point.y : rect!.bottom + 4;
			if (top + height > window.innerHeight - 8) top = Math.max(8, (point ? point.y : rect!.top) - height - 4);
			setPos(prev => prev && prev.left === left && prev.top === top ? prev : { left, top });
		};
		place();
		window.addEventListener("resize", place);
		return () => window.removeEventListener("resize", place);
	}); // 每次渲染都重算：删除二次确认后菜单变宽，需要重新收边。
	useEffect(() => {
		if (!className.split(" ").includes("lp-action-menu") || !pos) return;
		if (!ref.current?.contains(document.activeElement)) ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
	}, [className, !!pos]);
	return createPortal(
		<div
			ref={ref}
			role="menu"
			onKeyDown={event => {
				if (!className.split(" ").includes("lp-action-menu")) return;
				const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
				if (!buttons.length || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
				event.preventDefault();
				const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
				const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
				buttons[next].focus();
			}}
			className={`lp-menu-popover lp-menu-floating${className ? ` ${className}` : ""}`}
			style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? undefined : "hidden" }}
		>
			{children}
		</div>,
		document.querySelector(".design-workspace") ?? document.body,
	);
}

/** Props are deliberately NARROW (no whole-ChatState object): every field is
 *  stable while tokens stream in, so the shallow-compared memo() below skips
 *  this entire panel during streaming instead of re-reconciling the file tree
 *  and conversation lists on every delta. Add a prop here when adding a chat
 *  field usage — TypeScript enforces it at the call site. */
interface LeftPanelProps {
	directoryCollapsed: boolean;
	onToggleDirectory: () => void;
	notesOpen: boolean;
	scratchOpen: boolean;
	onNavigate: (target: "chat" | "notes" | "playground" | "knowledge") => void;
	notesList: ReactNode;
	onNewChat: (projectPath: string) => void;
	pendingCwd: string | null;
	ready: boolean;
	status: ConnStatus;
	cwd: string;
	sessionFile: string | null;
	conversations: ConversationSummary[];
	sessions: SessionSummary[];
	projects: ProjectSummary[];
	projectWorkspaces: ProjectWorkspaceCatalog | null;
	projectWorkspaceResult: Extract<ServerMessage, { type: "project_workspace_result" }> | null;
	/** Latest workspace-picker listing (drives FolderPickerModal). */
	dirBrowse: DirBrowse | null;
	activeConversationId: string;
	send: (
		msg:
			| { type: "list_sessions" }
			| { type: "list_projects" }
			| Extract<ClientMessage, { type: "list_project_workspaces" | "project_workspace_action" }>
			| { type: "switch_session"; path: string }
			| { type: "switch_conversation"; id: string }
			| { type: "set_cwd"; path: string; source?: "ui" }
			| { type: "remove_project"; path: string }
			| { type: "delete_session"; path: string }
			| { type: "rename_session"; path: string; name: string }
			| { type: "browse_dirs"; path?: string },
	) => boolean;
	/** True while the panel is actually on screen (desktop: always; mobile:
	 *  only while the drawer is open). Drives lazy loading of the session
	 *  list + recent projects — both scan session files on disk. */
	active: boolean;
}

function formatModified(ts: number, yesterday: string): string {
	const d = new Date(ts);
	const now = new Date();
	const sameDay = d.toDateString() === now.toDateString();
	if (sameDay) {
		return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	}
	const previous = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
	if (d.toDateString() === previous.toDateString()) return yesterday;
	return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const LeftPanel = memo(function LeftPanel({
	directoryCollapsed, notesOpen, scratchOpen, onNavigate, notesList, onNewChat, pendingCwd, ready, status, cwd, sessionFile, conversations, sessions, projects, projectWorkspaces, projectWorkspaceResult, dirBrowse, activeConversationId, send, active }: LeftPanelProps) {
	const { t, locale } = useI18n();
	const mac = document.documentElement.dataset.platform === "darwin";
	const [selectedWorkspace, setSelectedWorkspace] = useState(selectedProjectWorkspace);
	useEffect(() => {
		const sync = (event: Event) => setSelectedWorkspace((event as CustomEvent<string>).detail);
		window.addEventListener(PROJECT_WORKSPACE_SELECTION_EVENT, sync);
		return () => window.removeEventListener(PROJECT_WORKSPACE_SELECTION_EVENT, sync);
	}, []);
	const [workspaceForm, setWorkspaceForm] = useState<"create" | string | null>(null);
	const [workspaceOpen, setWorkspaceOpen] = useState(false);
	const [groupQuery, setGroupQuery] = useState("");
	const switcherRef = useRef<HTMLDivElement>(null);
	const switcherButton = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (!workspaceOpen) return;
		const outside = (event: PointerEvent) => {
			// The workspace action menu is rendered in a portal. Keep it mounted
			// through pointerup so Rename and Delete receive their click.
			if (event.target instanceof Element && event.target.closest(".lp-menu-popover")) return;
			if (!switcherRef.current?.contains(event.target as Node)) setWorkspaceOpen(false);
		};
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [workspaceOpen]);
	const [projectRename, setProjectRename] = useState<{ id: string; path: string; name: string } | null>(null);
	const projectRenameDialog = useDialogFocus<HTMLFormElement>(!!projectRename);
	const workspaceDialog = useDialogFocus<HTMLFormElement>(!!workspaceForm);
	const [workspaceName, setWorkspaceName] = useState("");
	const previousWorkspaceName = useRef({ id: "", name: "" });
	const [workspaceError, setWorkspaceError] = useState("");
	const [workspacePending, setWorkspacePending] = useState<{ requestId: string; kind: ProjectWorkspaceAction["kind"] } | null>(null);
	const selectedGroup = projectWorkspaces?.workspaces.find((group) => group.id === selectedWorkspace);
	const workspaceQuery = groupQuery.toLocaleLowerCase();
	const matchingGroups = workspaceOpen
		? projectWorkspaces?.workspaces.filter(group => group.name.toLocaleLowerCase().includes(workspaceQuery)) ?? []
		: [];
	const workspaceBusy = !ready || status !== "open" || !projectWorkspaces || !!workspacePending;
	/** An empty catalog offers creation without inventing a default group. */

	const chooseWorkspace = (id: string) => {
		setSelectedWorkspace(id);  setWorkspaceError(""); setWorkspaceOpen(false);
		selectProjectWorkspace(id);
	};
	useEffect(() => {
		if (projectWorkspaces && !selectedGroup) {
			const next = projectWorkspaces.workspaces[0]?.id ?? "";
			if (next !== selectedWorkspace) {
				if (projectWorkspaces.workspaces.length > 1) setSelectedWorkspace(next);
				else chooseWorkspace(next);
			}
		}
	}, [projectWorkspaces, selectedWorkspace, selectedGroup]);
	useEffect(() => {
		const previous = previousWorkspaceName.current;
		const next = { id: selectedGroup?.id ?? "", name: selectedGroup?.name ?? "" };
		// A remote rename updates an untouched form, preserving a local draft.
		setWorkspaceName((draft) => previous.id !== next.id || draft === previous.name ? next.name : draft);
		previousWorkspaceName.current = next;
	}, [selectedGroup?.id, selectedGroup?.name]);
	useEffect(() => {
		if (!workspacePending || projectWorkspaceResult?.requestId !== workspacePending.requestId) return;
		if (projectWorkspaceResult.ok) {
			if (workspacePending.kind === "create") { chooseWorkspace(projectWorkspaceResult.workspaceId ?? ""); onNavigate("chat"); }
			if (workspacePending.kind === "add") setPicking(false);
			setWorkspaceForm(null);
			setProjectRename(null);
			setWorkspaceError("");
		} else setWorkspaceError(projectWorkspaceResult.error ?? t("workspaceSaveFailed"));
		setWorkspacePending(null);
	}, [projectWorkspaceResult, workspacePending, t]);
	useEffect(() => {
		if (status !== "open") {
			setWorkspacePending(null);
			setWorkspaceError("");
		}
	}, [status]);
	const changeWorkspace = (action: ProjectWorkspaceAction) => {
		if (workspaceBusy || !projectWorkspaces) return;
		const requestId = randomUuid();
		if (send({ type: "project_workspace_action", requestId, revision: projectWorkspaces.revision, action })) {
			setWorkspacePending({ requestId, kind: action.kind }); setWorkspaceError("");
		} else setWorkspaceError(t("workspaceSaveFailed"));
	};
	const currentFile = sessionFile;
	const currentCwd = cwd;
	// Two-step delete confirm: which row ("proj:<path>" / "sess:<path>") is
	// awaiting its second click. Mirrors the settings-panel uninstall pattern.
	const [confirmDel, setConfirmDel] = useState<string | null>(null);

	// Inline session rename: which transcript path is being edited, and the
	// draft text. Empty draft clears the name (list falls back to first message).
	const [renaming, setRenaming] = useState<string | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [contextMenuPoint, setContextMenuPoint] = useState<{ x: number; y: number } | undefined>();
	const [openMenu, setOpenMenu] = useState<string | null>(null);
	const [collapsedActive, setCollapsedActive] = useState(false);
	useEffect(() => setCollapsedActive(false), [cwd, selectedWorkspace, activeConversationId]);
	useEffect(() => {
		if (!openMenu) return;
		const closeOutside = (event: PointerEvent) => {
			// 菜单本体已 portal 到 app 根节点，不再位于 .lp-menu-zone 内。
			if (event.target instanceof Element && event.target.closest(".lp-menu-popover")) return;
			const zone = event.target instanceof Element ? event.target.closest<HTMLElement>(".lp-menu-zone") : null;
			if (zone?.dataset.menuKey !== openMenu) setOpenMenu(null);
		};
		const closeEscape = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setOpenMenu(null);
				document.querySelector<HTMLElement>(`[data-context-menu-key="${CSS.escape(openMenu)}"], .lp-menu-zone[data-menu-key="${CSS.escape(openMenu)}"] .lp-menu-trigger`)?.focus();
			}
		};
		// fixed 定位不跟随侧栏滚动：任何容器滚动时直接收起菜单。
		const closeScroll = (event: Event) => {
			if (event.target instanceof Element && event.target.closest(".lp-menu-popover")) return;
			setOpenMenu(null);
		};
		document.addEventListener("pointerdown", closeOutside);
		document.addEventListener("keydown", closeEscape);
		document.addEventListener("scroll", closeScroll, true);
		return () => { document.removeEventListener("pointerdown", closeOutside); document.removeEventListener("keydown", closeEscape); document.removeEventListener("scroll", closeScroll, true); };
	}, [openMenu]);

	// "Open folder": the recent-project list only ever grew as a side effect
	// of the /cwd slash command — this is the panel's own entry point. Opens
	// a server-driven directory picker (see FolderPickerModal for why a
	// native OS dialog can't work here).
	const [picking, setPicking] = useState(false);

	// Lazy load + stale-while-revalidate: (re)fetch whenever the panel is on
	// screen, the connection is ready, or the workspace changed. Old data
	// stays visible while the fresh listing is in flight.
	useEffect(() => {
		if (!active || !ready || status !== "open") return;
		if (!cwd) return;
		send({ type: "list_sessions" });
		send({ type: "list_projects" });
		send({ type: "list_project_workspaces" });
	}, [active, ready, status, cwd, send]);

	const displayName = (s: SessionSummary): string => {
		// s.name is a user rename (kept verbatim); the fallback is the SDK's
		// raw first-user-message, which for a skill invocation is the entire
		// expanded SKILL.md body — collapse that to "skill:name · args"
		// instead of dumping (and truncating mid-sentence) the raw text.
		const title = s.name || convByFile.get(s.path)?.title || skillAwarePreview(s.firstMessage);
		return conversationDisplayTitle(title.length > 0 ? title : t("emptyChat"), s.firstMessage, s.name, s.messageCount, locale);
	};

	// 运行中的对话原来单独列一段，放在历史对话上面。问题是它平时是空的，一新建
	// 对话就突然冒出来一段带标题的区块，看起来像侧栏多了个列表；而那条对话的
	// transcript 其实已经在磁盘上、也在 list_sessions 的返回里，只是被过滤掉了。
	//
	// 现在合成一段。运行中的状态不靠分区表达，靠历史行自己的圆点（绿色脉冲）。
	// 要紧的是点击行为得跟着分流：有活运行时的那条必须走 switch_conversation
	// （按运行时 id 切过去），不能走 switch_session——后者会从磁盘重新恢复一个
	// 已经有活运行时的对话，等于把它重建一遍。
	const convByFile = new Map<string, ConversationSummary>();
	for (const conv of conversations) {
		if (conv.sessionFile) convByFile.set(conv.sessionFile, conv);
	}
	// 刚新建、还没落盘（或者 list_sessions 还没刷新到）的对话，在 sessions 里
	// 找不到对应项。这些单独补在列表最前面，否则新建的对话会从侧栏里整个消失
	// ——这正是「新建会话不立刻出现在历史对话列表」的成因。
	const sessionPaths = new Set(sessions.map((sess) => sess.path));
	const pendingConvs = conversations.filter(
		(conv) => !conv.sessionFile || !sessionPaths.has(conv.sessionFile),
	);

	const projectName = (path: string): string => {
		if (selectedGroup?.projectNames?.[path]) return selectedGroup.projectNames[path];
		const normalized = path.replace(/\\/g, "/").replace(/\/$/, "") || "/";
		if (normalized === "/" || /^[A-Za-z]:$/.test(normalized)) return t("rootDir");
		if (/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)$/.test(normalized)) return "~";
		return normalized.split("/").at(-1) || normalized;
	};
	const projectActivity = (project: ProjectSummary) => Math.max(
		project.lastUsed,
		project.lastConversationAt ?? 0,
		project.path === currentCwd && sessions.length ? Math.max(...sessions.map((session) => session.modified)) : 0,
	);
	const sortedProjects = workspaceProjects(projects, projectWorkspaces, selectedWorkspace, "").sort((a, b) =>
		Number(b.path === currentCwd) - Number(a.path === currentCwd) ||
		projectActivity(b) - projectActivity(a) || a.path.localeCompare(b.path),
	);

	const showChatActions = !notesOpen && !scratchOpen;
	const directoryHint = showChatActions && currentCwd && !selectedGroup?.paths.includes(currentCwd) && (
		<span className="workspace-chat-directory" title={currentCwd}>
			{t("workspaceChatDirectory")} · <bdi>{projectName(currentCwd)}</bdi>
		</span>
	);
	const newChatDisabled = !ready || !!pendingCwd;
	const newProjectChat = (path: string) => {
		setOpenMenu(null);
		setCollapsedActive(false);
		onNewChat(path);
	};
	const newChatButton = (path: string) => {
		const current = path === currentCwd;
		const shortcut = mac ? "⌘N" : "Ctrl+N";
		return <button type="button" className="workspace-new-chat" disabled={newChatDisabled}
			aria-label={t("projectNewChat", { name: projectName(path) })}
			aria-keyshortcuts={current ? (mac ? "Meta+N" : "Control+N") : undefined}
			title={`${t("workspaceNewChat")}${current ? ` (${shortcut})` : ""} · ${path}`}
			onClick={() => newProjectChat(path)}>
			{pendingCwd === path ? <span className="thinking-spinner project-spinner" aria-hidden="true" /> : <TbFolderPlus aria-hidden="true" />}
		</button>;
	};
	const history = (
			<div className="panel-sessions">
				<div className="sessions-scroll">
					{sessions.length === 0 && pendingConvs.length === 0 && (
						<div className="panel-empty">{t("noHistory")}</div>
					)}
					{pendingConvs.map((c) => {
						const active = activeConversationId === c.id;
						return (
							<button
								type="button"
								key={c.id}
								aria-current={active ? "true" : undefined}
								className={`session-item ${active ? "active" : ""}`}
								title={`${c.title}\n${
									active ? t("current") : t("messageCount", { n: c.messageCount })
								}`}
								onClick={() => {
									if (!active) send({ type: "switch_conversation", id: c.id });
								}}
							>
								<span
									className="session-dot"
									style={{ visibility: active && ready && status === "open" ? "visible" : "hidden" }}
									title={active && ready && status === "open" ? t("connected") : undefined}
								/>
								<span className="session-info">
									<span className="session-title">{conversationDisplayTitle(c.title, undefined, undefined, c.messageCount, locale)}</span>
									{!!c.branchPoints && <small>{t("treeBranches", { n: c.branchPoints })}</small>}
									{c.parentSessionPath && <small title={c.parentSessionPath}>{t("treeDerived", { name: sessions.find(parent => parent.path === c.parentSessionPath)?.name || c.parentSessionPath.split(/[\\/]/).pop() || "" })}</small>}
								</span>
								<span className="session-time">{formatModified(c.createdAt ?? Date.now(), t("yesterday"))}</span>
							</button>
						);
					})}
					{sessions.map((s) => {
						const conv = convByFile.get(s.path);
						const active = conv
							? activeConversationId === conv.id
							: currentFile === s.path;
						if (renaming === s.path) {
							return (
								<form
									className="lp-inline-form"
									key={s.path}
									onSubmit={(e) => {
										e.preventDefault();
										send({
											type: "rename_session",
											path: s.path,
											name: renameDraft.trim(),
										});
										setRenaming(null);
									}}
								>
									{/* biome-ignore lint/a11y/noAutofocus: opened by an explicit click */}
									<input
										autoFocus
										className="lp-inline-input"
										placeholder={t("renameSessionPlaceholder")}
										value={renameDraft}
										onChange={(e) => setRenameDraft(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Escape") setRenaming(null);
										}}
									/>
									<button type="submit" className="lp-inline-ok" title={t("confirm")}>
										<FiCheck />
									</button>
									<button
										type="button"
										className="lp-inline-cancel"
										title={t("cancel")}
										onClick={() => setRenaming(null)}
									>
										<FiX />
									</button>
								</form>
							);
						}
						const title = displayName(s);
						return (
							<div
								className="lp-row"
								key={s.path}
								onMouseLeave={() =>
									setConfirmDel((k) => (k === `sess:${s.path}` ? null : k))
								}
							>
								<button
									type="button"
									className={`session-item ${active ? "active" : ""}`}
									aria-current={active ? "true" : undefined}
									data-context-menu-key={`sess:${s.path}`}
									aria-haspopup="menu"
									aria-expanded={openMenu === `sess:${s.path}`}
									onContextMenu={event => { event.preventDefault(); event.stopPropagation(); setConfirmDel(null); setContextMenuPoint({ x: event.clientX, y: event.clientY }); setOpenMenu(`sess:${s.path}`); }}
									onKeyDown={event => { if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); setConfirmDel(null); setContextMenuPoint({ x: rect.left, y: rect.bottom }); setOpenMenu(`sess:${s.path}`); } }}
									title={`${title}\n${s.path}\n${
										active
											? t("current")
											: t("messageCount", { n: s.messageCount })
									}`}
									onClick={() => {
										if (active) return;
										send(
											conv
												? { type: "switch_conversation", id: conv.id }
												: { type: "switch_session", path: s.path },
										);
									}}
								>
									<span
										className="session-dot"
									style={{ visibility: active && ready && status === "open" ? "visible" : "hidden" }}
										title={active && ready && status === "open" ? t("connected") : undefined}
									/>
									<span className="session-info">
										<span className="session-title">{title}</span>
										{!!(conv?.branchPoints ?? s.branchPoints) && <small>{t("treeBranches", { n: conv?.branchPoints ?? s.branchPoints ?? 0 })}</small>}
										{s.parentSessionPath && <small title={s.parentSessionPath}>{t("treeDerived", { name: sessions.find(parent => parent.path === s.parentSessionPath)?.name || s.parentSessionPath.split(/[\\/]/).pop() || "" })}</small>}
									</span>
									{s.source === "tui" && (
										<span className="session-src" title={t("tuiTip")}>
											TUI
										</span>
									)}
									<span className="session-time">
										{formatModified(s.modified, t("yesterday"))}
									</span>
								</button>
								<div className={`lp-menu-zone${openMenu === `sess:${s.path}` ? " is-open" : ""}`} data-menu-key={`sess:${s.path}`}>
									{openMenu === `sess:${s.path}` && <LpMenuPopover menuKey={`sess:${s.path}`} point={contextMenuPoint} className="session-action-menu lp-action-menu">
										<button type="button" role="menuitem" onClick={() => { setRenameDraft(s.name ?? displayName(s)); setRenaming(s.path); setOpenMenu(null); }}><FiEdit2 aria-hidden="true" /><span>{t("sessionMenuRename")}</span></button>
										<div className="project-menu-divider" role="separator" />
										<button type="button" role="menuitem" className="danger" onClick={() => {
											if (confirmDel === `sess:${s.path}`) { send({ type: "delete_session", path: s.path }); setConfirmDel(null); setOpenMenu(null); }
											else setConfirmDel(`sess:${s.path}`);
										}}><FiTrash2 aria-hidden="true" /><span className="session-menu-delete-copy"><span>{confirmDel === `sess:${s.path}` ? t("deleteSessionConfirm") : t("sessionMenuDelete")}</span><small>{t("sessionMenuDeleteHint")}</small></span></button>
									</LpMenuPopover>}
								</div>
							</div>
						);
					})}
				</div>
			</div>
	);
	return (
		<aside className={`panel panel-left workspace-navigation compact-navigation ${directoryCollapsed ? "directory-collapsed" : ""}`}>
			<div className="global-navigation">
				<div className="compact-brand"><BrandWordmark /></div>
				<div className="workspace-actions" role="group" aria-label={t("quickActions")}>
					<div className="compact-workspace-switcher" ref={switcherRef} onKeyDown={event => {
						if (workspaceOpen && event.key === "Escape" && !event.nativeEvent.isComposing) {
							event.preventDefault();
							event.stopPropagation();
							setWorkspaceOpen(false);
							switcherButton.current?.focus();
							return;
						}
						if (workspaceOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
							const buttons = Array.from(switcherRef.current?.querySelectorAll<HTMLButtonElement>(".workspace-picker button:not(:disabled)") ?? []);
							if (buttons.length) { event.preventDefault(); const index = buttons.indexOf(document.activeElement as HTMLButtonElement); buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus(); }
						}
					}}>
						<button type="button" ref={switcherButton} className="compact-workspace-trigger"
							title={selectedGroup?.name ?? t("workspaceSelect")}
							aria-label={selectedGroup ? `${t("desktopWorkspace")} · ${selectedGroup.name}` : t("workspaceSelect")}
							aria-expanded={workspaceOpen} aria-haspopup="dialog"
							onClick={() => { setGroupQuery(""); setWorkspaceOpen(value => !value); }}>
							<WorkspaceBook />
							<small>{t("terminalWorkspace")}</small>
							<span>{selectedGroup?.name ?? t("workspaceSelect")}</span>
							<FiChevronDown aria-hidden="true" />
						</button>
						{workspaceOpen && <div className="workspace-picker" role="dialog" aria-label={t("workspaceSelect")}>
							<input autoFocus type="search" aria-label={t("workspaceFilter")} placeholder={t("workspaceFilter")} value={groupQuery} onChange={event => setGroupQuery(event.target.value)} />
							<div className="workspace-list">
								{matchingGroups.map(group => <div className="workspace-list-row" key={group.id}>
									<button className={selectedWorkspace === group.id ? "active" : ""} disabled={!!workspacePending} onClick={() => { chooseWorkspace(group.id); onNavigate("chat"); }}><WorkspaceBook /><span>{group.name}</span>{selectedWorkspace === group.id && <FiCheck className="workspace-selected-check" />}</button>
									<div className={`lp-menu-zone${openMenu === `ws:${group.id}` ? " is-open" : ""}`} data-menu-key={`ws:${group.id}`}><button className="lp-menu-trigger" aria-label={`${group.name} · ${t("more")}`} aria-haspopup="menu" aria-expanded={openMenu === `ws:${group.id}`} onClick={() => setOpenMenu(openMenu === `ws:${group.id}` ? null : `ws:${group.id}`)}><FiMoreHorizontal /></button>
										{openMenu === `ws:${group.id}` && <LpMenuPopover menuKey={`ws:${group.id}`}>
											<button role="menuitem" disabled={workspaceBusy} onClick={() => { setWorkspaceName(group.name); setWorkspaceForm(group.id); setOpenMenu(null); setWorkspaceOpen(false); }}>{t("workspaceRename")}</button>
											<button role="menuitem" disabled={workspaceBusy} onClick={() => { if (window.confirm(t("workspaceDeleteHint"))) { changeWorkspace({ kind: "delete", id: group.id }); setOpenMenu(null); } }}>{t("workspaceDelete")}</button>
										</LpMenuPopover>}
									</div>
								</div>)}
								{!matchingGroups.length && <p className="panel-empty">{t("workspaceFilterEmpty")}</p>}
							</div>
							<div className="workspace-picker-actions">
								{selectedGroup && <button type="button" disabled={workspaceBusy} onClick={() => {
									switcherButton.current?.focus();
									setWorkspaceOpen(false);
									setPicking(true);
								}}>
									<LuFolderPlus aria-hidden="true" />{t("workspaceAddFolder")}
								</button>}
								<button type="button" className="workspace-picker-create" disabled={workspaceBusy} onClick={() => { setWorkspaceName(""); setWorkspaceForm("create"); setWorkspaceOpen(false); }}>
									<LuBookPlus aria-hidden="true" />{t("workspaceNew")}
								</button>
							</div>
						</div>}
					</div>
					{selectedGroup && directoryHint}
					{showChatActions && sortedProjects.length > 0 && <div className="workspace-projects-bar">
						<span className="workspace-projects-label">{t("workspaceProjects")}</span>
					</div>}
				</div>
				{workspaceError && <p className="workspace-group-error" role="alert">{workspaceError}</p>}

				<button type="button" className="compact-project-shortcut" title={t("workspaceProjects")} aria-label={t("workspaceProjects")} onClick={() => onNavigate("chat")}><FiFolder aria-hidden="true" /></button>
				<div className="sidebar-body">
			<div className="workspace-directory">
			{notesOpen ? notesList : <>
			{!selectedGroup && <>
				<WorkspaceStart disabled={workspaceBusy} onClick={() => { setWorkspaceName(""); setWorkspaceForm("create"); }} />
				{directoryHint}
			</>}

			{selectedGroup && <div className="panel-projects" role="region" aria-label={t("workspaceProjects")}>
				<div className="projects-scroll">
					{sortedProjects.length === 0 && <WorkspaceStart project disabled={workspaceBusy} onClick={() => setPicking(true)} />}
					{sortedProjects.map((p) => {
						const active = currentCwd === p.path;
						const pending = pendingCwd === p.path;
						const expanded = active && !collapsedActive;
						const count = active ? Math.max(p.conversationCount ?? 0, sessions.length + pendingConvs.length) : p.conversationCount;
						const countLabel = count === undefined ? undefined : count === 1 ? t("projectSingleChat") : t("projectChatCount", { n: count });
						const lastActive = projectActivity(p);
						return (
							<div
								className="lp-row project-row"
								key={p.path}
								onMouseLeave={() =>
									setConfirmDel((k) => (k === `proj:${p.path}` ? null : k))
								}
							>
								<button
									type="button"
									className={`project-item ${active ? "active" : ""} ${pending ? "pending" : ""}`}
									aria-expanded={expanded}
									data-context-menu-key={`proj:${p.path}`}
									aria-haspopup="menu"
									onContextMenu={event => { event.preventDefault(); event.stopPropagation(); setConfirmDel(null); setContextMenuPoint({ x: event.clientX, y: event.clientY }); setOpenMenu(`proj:${p.path}`); }}
									onKeyDown={event => { if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); setConfirmDel(null); setContextMenuPoint({ x: rect.left, y: rect.bottom }); setOpenMenu(`proj:${p.path}`); } }}
									title={p.path}
									onClick={() => {
										if (active) setCollapsedActive(value => !value);
										else {
											setCollapsedActive(false);
											send({ type: "set_cwd", path: p.path, source: "ui" });
										}
									}}
								>
									<ProjectBook />
									{active && <FiChevronDown className="project-disclosure" aria-hidden="true" />}
									<span className="project-info">
										<span className="project-title">
											<span className="project-name" title={selectedGroup.projectNames?.[p.path]}>{projectName(p.path)}</span>
											{countLabel && <span className="project-count" aria-label={countLabel}
												title={lastActive ? `${countLabel} · ${formatModified(lastActive, t("yesterday"))}` : countLabel}>{count}</span>}
										</span>
										<span className="project-path">{projectPathHint(p.path)}</span>
									</span>
								</button>
								<div className={`lp-menu-zone${openMenu === `proj:${p.path}` ? " is-open" : ""}`} data-menu-key={`proj:${p.path}`}>
									{showChatActions && newChatButton(p.path)}
									{openMenu === `proj:${p.path}` && <LpMenuPopover menuKey={`proj:${p.path}`} point={contextMenuPoint} className="workspace-project-menu lp-action-menu">
										{showChatActions && <button type="button" role="menuitem" disabled={newChatDisabled} onClick={() => newProjectChat(p.path)}><TbFolderPlus aria-hidden="true" /><span>{t("newChat")}</span></button>}
										<button type="button" role="menuitem" disabled={workspaceBusy} onClick={() => { setOpenMenu(null); setWorkspaceError(""); setProjectRename({ id: selectedGroup.id, path: p.path, name: projectName(p.path) }); }}><FiEdit2 aria-hidden="true" /><span>{t("workspaceRename")}</span></button>
										<div className="project-menu-divider" role="separator" />
										<button type="button" role="menuitem" disabled={workspaceBusy} className="danger" onClick={() => {
											if (confirmDel === `proj:${p.path}`) { changeWorkspace({ kind: "remove", id: selectedGroup.id, path: p.path }); setConfirmDel(null); setOpenMenu(null); }
											else setConfirmDel(`proj:${p.path}`);
										}}><FiFolderMinus aria-hidden="true" /><span>{confirmDel === `proj:${p.path}` ? t("deleteProjectConfirm") : t("workspaceRemoveProject")}</span></button>
									</LpMenuPopover>}
								</div>
								{expanded && history}
							</div>
						);
					})}
				</div>
			</div>}
			</>}
			</div>
				</div>
			</div>
			{projectRename && <div className="wiki-modal-backdrop"><form ref={projectRenameDialog} className="wiki-confirm workspace-name-dialog" role="dialog" aria-modal="true" aria-label={t("projectRenameTitle")} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setProjectRename(null); } }} onSubmit={event => { event.preventDefault(); changeWorkspace({ kind: "rename_project", ...projectRename }); }}>
				<h2>{t("projectRenameTitle")}</h2>
				<label className="workspace-name-field"><span>{t("projectDisplayName")}</span><input autoFocus value={projectRename.name} maxLength={80} onFocus={event => event.currentTarget.select()} onChange={event => setProjectRename({ ...projectRename, name: event.target.value })} /></label>
				<p>{t("projectRenameHint")}</p>
				{workspaceError && <p role="alert">{workspaceError}</p>}
				<div className="workspace-name-actions"><button type="button" onClick={() => setProjectRename(null)}>{t("cancel")}</button><button disabled={workspaceBusy || !projectRename.name.trim()}>{t("workspaceRename")}</button></div>
			</form></div>}
			{workspaceForm && <div className="wiki-modal-backdrop"><form ref={workspaceDialog} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setWorkspaceForm(null); } }} className="wiki-confirm workspace-name-dialog" role="dialog" aria-modal="true" aria-label={t(workspaceForm === "create" ? "workspaceNew" : "workspaceRename")} onSubmit={event => { event.preventDefault(); changeWorkspace(workspaceForm === "create" ? { kind: "create", name: workspaceName } : { kind: "rename", id: workspaceForm, name: workspaceName }); }}>
				<h2>{t(workspaceForm === "create" ? "workspaceNew" : "workspaceRename")}</h2>
				<label className="workspace-name-field"><span>{t("workspaceName")}</span><input autoFocus placeholder={t("workspaceName")} aria-label={t("workspaceName")} value={workspaceName} maxLength={80} onChange={event => setWorkspaceName(event.target.value)} /></label>
				{workspaceError && <p role="alert">{workspaceError}</p>}
				<div className="workspace-name-actions"><button type="button" onClick={() => setWorkspaceForm(null)}>{t("cancel")}</button><button disabled={workspaceBusy || !workspaceName.trim()}>{t(workspaceForm === "create" ? "workspaceCreate" : "workspaceRename")}</button></div>
			</form></div>}

			{/* The mobile drawer is transformed. Keep the picker relative to the viewport. */}
			{picking && selectedGroup && createPortal(
				<FolderPickerModal
					dirBrowse={dirBrowse}
					initialPath={cwd || selectedGroup.paths[0]}
					busy={workspaceBusy}
					error={workspaceError}
					pickLabel={t("workspaceAddProject")}
					onBrowse={(path) => send({ type: "browse_dirs", path })}
					onPick={(path) => {
						changeWorkspace({ kind: "add", id: selectedGroup.id, path });
					}}
					onClose={() => setPicking(false)}
				/>,
				document.querySelector(".design-workspace") ?? document.body,
			)}
		</aside>
	);
});
