/* ------------------------------------------------------------------ */
/* read-only git queries (server-side execFile)                        */
/*                                                                     */
/* The panel's status / diff / history queries go through the dedicated */
/* scm_status / scm_filediff / scm_commit wire messages: the server runs */
/* plain `git` via execFile (no shell — no prompts, no echo, no ANSI)   */
/* and replies with structured JSON in scm_data. Requests are matched   */
/* by reqId; every request is answered exactly once so the UI can never */
/* get stuck "loading".                                                 */
/*                                                                     */
/* Switch/push/pull run through the bounded SCM operation endpoint.    */
/* Commit and staging still use the visible terminal.                  */
/* ------------------------------------------------------------------ */

import { useCallback, useEffect, useRef, useState } from "react";
import {
	FiArrowDown,
	FiArrowUp,
	FiCheck,
	FiGitBranch,
	FiRefreshCw,
	FiTerminal,
	FiSearch,
	FiX,
} from "react-icons/fi";
import type { ChatState, TerminalMeta } from "../use-chat";
import type { ClientMessage, CommandDef, ServerMessage } from "../types";
import { withToken } from "../auth-token";
import { getClientId } from "../use-chat";
import type { ScmOperationRequest, ScmOperationResult } from "../types";
import { randomUuid } from "../uuid";
import { useT } from "../i18n";
import { parseUnifiedDiff } from "../changes";
import { ChangeCounts } from "./ChangeSummaryCard";
import { ChangeDiff } from "./ChangeDiff";
import { FileName } from "./ChatFile";

/* ------------------------------------------------------------------ */
/* data shapes                                                         */
/* ------------------------------------------------------------------ */

export interface ScmFile {
	/** Repo-relative path (unquoted). */
	path: string;
	/** porcelain index (staged) status letter. */
	x: string;
	/** porcelain worktree status letter. */
	y: string;
}

export interface ScmStatus {
	branch: string;
	detached: boolean;
	upstream: string | null;
	ahead: number;
	behind: number;
	upstreamGone: boolean;
	files: ScmFile[];
}

export interface ScmBranch {
	name: string;
	current: boolean;
	/** Remote name for remote-tracking refs ("origin/main" → "origin"). */
	remote?: string | boolean;
}

interface ScmCommit {
	hash: string;
	shortHash: string;
	author: string;
	date: string;
	subject: string;
	decorations: string;
	/** The graph prefix emitted by `git log --graph` (for example `| * `). */
	graph: string;
}

interface StatInfo {
	add: number;
	del: number;
}

type FileKind = "staged" | "unstaged" | "untracked" | "both";

function fileKind(f: ScmFile): FileKind {
	if (f.x === "?" && f.y === "?") return "untracked";
	const staged = f.x !== " " && f.x !== "?";
	const unstaged = f.y !== " " && f.y !== "?";
	if (staged && unstaged) return "both";
	if (staged) return "staged";
	return "unstaged";
}

interface ScmTerminalBridge {
	create: (meta: TerminalMeta) => void;
	close: (id: string) => void;
	register: (
		conversationId: string,
		id: string,
		writer: { write(data: string): void; dispose(): void },
	) => () => void;
	restart: (id: string) => void;
}

export interface ScmPanelProps {
	chat: ChatState;
	send: (msg: ClientMessage) => boolean;
	terminal: ScmTerminalBridge;
	/** True when this view is currently visible (drives auto-refresh). */
	active: boolean;
	commitToShow?: { hash: string; token: number } | null;
	/** Switch the top-level view to the terminal (write ops run there). */
	onSwitchToTerminal: () => void;
}

export function ScmPanel({
	chat,
	send,
	terminal,
	active,
	commitToShow,
	onSwitchToTerminal,
}: ScmPanelProps) {
	const t = useT();
	const [status, setStatus] = useState<ScmStatus | null>(null);
	const [operation, setOperation] = useState<{ running: boolean; error?: string; text?: string }>();
	const operationRef = useRef(false);
	const operationEpoch = useRef(0);
	useEffect(() => { operationEpoch.current++; operationRef.current = false; setOperation(undefined); return () => { operationEpoch.current++; }; }, [chat.state?.cwd, chat.state?.conversationId]);
	const branchSelectionEdited = useRef(false);
	const [branches, setBranches] = useState<ScmBranch[]>([]);
	const [branchSel, setBranchSel] = useState("");
	const [statMap, setStatMap] = useState<Map<string, StatInfo>>(new Map());
	const [viewMode, setViewMode] = useState<"changes" | "history">("changes");
	const [history, setHistory] = useState<ScmCommit[]>([]);
	const [selectedCommit, setSelectedCommit] = useState<ScmCommit | null>(null);
	const [commitDetail, setCommitDetail] = useState("");
	const [commitLoading, setCommitLoading] = useState(false);
	const [selected, setSelected] = useState<ScmFile | null>(null);
	const [fileDiff, setFileDiff] = useState<{
		file: ScmFile;
		staged: string;
		worktree: string;
		untracked: boolean;
		untrackedText?: string;
		untrackedKind?: "text" | "binary" | "directory";
		untrackedTruncated?: boolean;
	} | null>(null);
	const [diffLoading, setDiffLoading] = useState(false);
	const [busy, setBusy] = useState(false);
	const [historyLoading, setHistoryLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notRepo, setNotRepo] = useState(false);
	const [fileQuery, setFileQuery] = useState("");
	const fileSearchRef = useRef<HTMLInputElement>(null);
	useEffect(() => setFileQuery(""), [chat.state?.cwd]);
	const normalizedQuery = fileQuery.trim().toLocaleLowerCase();
	const filteredFiles = (status?.files ?? []).filter(file => file.path.toLocaleLowerCase().includes(normalizedQuery));
	const [commitMsg, setCommitMsg] = useState("");

	/** Monotonic request id — responses are matched per pending slot below. */
	const seqRef = useRef(0);
	const statusReqRef = useRef(-1);
	const diffReqRef = useRef(-1);
	const commitReqRef = useRef(-1);
	const historyReqRef = useRef(-1);
	/** Cwd the last refresh ran against — a workspace switch resets state. */
	const lastCwdRef = useRef<string | undefined>(undefined);
	/** The file whose diff is in flight (scm_data carries no request context). */
	const selectedFileRef = useRef<ScmFile | null>(null);
	/** Terminal tab list snapshot — detects git write-command completion. */
	const prevTerminalsRef = useRef<TerminalMeta[]>([]);

	/**
	 * Apply an scm_data response that matches one of our in-flight requests.
	 * The server answers every request exactly once (ok or error), so loading
	 * states always settle — no queues or timeouts needed on this side.
	 */
	const applyScmData = useCallback(
		(data: Extract<ServerMessage, { type: "scm_data" }>) => {
			if (data.reqId === statusReqRef.current) {
				statusReqRef.current = -1;
				setBusy(false);
				setError(null);
				if (!data.ok) {
					setError(data.error ?? "查询失败");
					return;
				}
				if (data.notRepo) {
					setNotRepo(true);
					setStatus(null);
					setBranches([]);
					setStatMap(new Map());
					setHistory([]);
					setSelectedCommit(null);
					setCommitDetail("");
					setFileDiff(null);
					return;
				}
				setNotRepo(false);
				const st: ScmStatus = {
					branch: data.branch ?? "",
					detached: !!data.detached,
					upstream: data.upstream ?? null,
					ahead: data.ahead ?? 0,
					behind: data.behind ?? 0,
					upstreamGone: !!data.upstreamGone,
					files: (data.files ?? []).map((f) => ({ ...f })),
				};
				const brs: ScmBranch[] = (data.branches ?? []).map((x) => ({ ...x }));
				const stats = new Map<string, StatInfo>();
				for (const [path, pair] of Object.entries(data.stats ?? {})) {
					stats.set(path, { add: pair[0], del: pair[1] });
				}
				setStatus(st);
				setBranches(brs);
				setStatMap(stats);
				setBranchSel((prev) => {
					if (branchSelectionEdited.current && brs.some(x => x.name === prev)) return prev;
					if (st.detached) return prev || "";
					if (st.branch && brs.some((x) => x.name === st.branch)) return st.branch;
					if (prev && brs.some((x) => x.name === prev)) return prev;
					return brs[0]?.name ?? "";
				});
				setFileDiff((prev) =>
					prev && !st.files.some((f) => f.path === prev.file.path)
						? null
						: prev,
				);
			} else if (data.reqId === diffReqRef.current) {
				diffReqRef.current = -1;
				setDiffLoading(false);
				if (!data.ok) {
					setError(data.error ?? "查询失败");
					return;
				}
				const file = selectedFileRef.current;
				if (!file) return;
				setFileDiff({
					file,
					staged: data.stagedText ?? "",
					worktree: data.worktreeText ?? "",
					untracked: !!data.untracked,
					untrackedText: data.untrackedText,
					untrackedKind: data.untrackedKind,
					untrackedTruncated: data.untrackedTruncated,
				});
			} else if (data.reqId === historyReqRef.current) {
				historyReqRef.current = -1;
				setHistoryLoading(false);
				if (!data.ok) {
					setError(data.error ?? "查询失败");
					return;
				}
				setHistory((data.history ?? []).map((c) => ({ ...c })));
			} else if (data.reqId === commitReqRef.current) {
				commitReqRef.current = -1;
				setCommitLoading(false);
				if (!data.ok) {
					setError(data.error ?? "查询失败");
					return;
				}
				setCommitDetail(data.text ?? "");
			}
		},
		[],
	);

	// Responses arrive through chat.scmData — apply when the reqId matches.
	useEffect(() => {
		for (const data of Object.values(chat.scmPanelResults)) {
			if (data && data.cwd === chat.state?.cwd) applyScmData(data);
		}
	}, [chat.scmPanelResults, chat.state?.cwd, applyScmData]);

	/**
	 * Send an scm query and arm its pending slot. Returns false (without
	 * arming anything) when the socket is gone — otherwise the missing
	 * response would leave the spinner spinning forever.
	 */
	const sendScm = useCallback(
		(
			msg:
				| { type: "scm_status" }
				| { type: "scm_history" }
				| { type: "scm_filediff"; path: string }
				| { type: "scm_commit"; hash: string },
			slot: React.MutableRefObject<number>,
		): boolean => {
			if (!chat.ready || chat.status !== "open") return false;
			const id = ++seqRef.current;
			if (!send({ ...msg, reqId: id } as ClientMessage)) {
				seqRef.current -= 1;
				return false;
			}
			slot.current = id;
			return true;
		},
		[chat.ready, chat.status, send],
	);

	/* ------------------------------------------------------------------ */
	/* status refresh + per-file diff                                      */
	/* ------------------------------------------------------------------ */

	const refresh = useCallback(
		(_manual = false, silent = false) => {
			if (!chat.ready || chat.status !== "open") return;
			if (!chat.state?.cwd) return;
			// Workspace switch → reset stale selections so nothing from the
			// previous repo leaks into the new one.
			if (lastCwdRef.current !== undefined && lastCwdRef.current !== chat.state.cwd) {
				setStatus(null);
				setBranches([]);
				branchSelectionEdited.current = false;
				setStatMap(new Map());
				setHistory([]);
				setHistoryLoading(false);
				historyReqRef.current = -1;
				setSelectedCommit(null);
				setCommitDetail("");
				setFileDiff(null);
				setSelected(null);
			}
			lastCwdRef.current = chat.state.cwd;
			setError(null);
			if (sendScm({ type: "scm_status" }, statusReqRef)) {
				if (!silent) setBusy(true);
			}
		},
		[chat.ready, chat.state?.cwd, chat.status, sendScm],
	);

	const showFileDiff = useCallback(
		(f: ScmFile) => {
			setSelected(f);
			setSelectedCommit(null);
			selectedFileRef.current = f;
			setFileDiff(null);
			setDiffLoading(true);
			setError(null);
			if (!sendScm({ type: "scm_filediff", path: f.path }, diffReqRef)) {
				setDiffLoading(false);
				setError(t("scmConnecting"));
			}
		},
		[sendScm, t],
	);

	const showCommitDetail = useCallback(
		(commit: ScmCommit) => {
			setSelectedCommit(commit);
			setSelected(null);
			setFileDiff(null);
			setCommitDetail("");
			setCommitLoading(true);
			setError(null);
			if (!sendScm({ type: "scm_commit", hash: commit.hash }, commitReqRef)) {
				setCommitLoading(false);
			}
		},
		[sendScm],
	);

	/* ------------------------------------------------------------------ */
	/* write operations → visible terminal tab                             */
	/* ------------------------------------------------------------------ */

	const runGitCommand = useCallback(
		(title: string, command: string) => {
			if (!chat.ready || operationRef.current) return;
			const def: CommandDef = { name: title, command, cwd: "${pwd}" };
			const existing = chat.terminals.find((tm) => tm.title === title);
			if (existing) {
				terminal.restart(existing.id);
				send({
					type: "run_command",
					terminalId: existing.id,
					workspaceId: existing.workspaceId,
					command: def,
					cols: 80,
					rows: 24,
				});
			} else {
				const id = randomUuid();
				terminal.create({
					id,
					workspaceId: chat.state?.workspaceId ?? "",
					title,
					cwd: chat.state?.cwd ?? "",
					cols: 80,
					rows: 24,
					running: true,
					exitCode: null,
					command: def,
				});
			}
			onSwitchToTerminal();
		},
		[chat.ready, chat.state?.cwd, chat.terminals, onSwitchToTerminal, send, terminal],
	);

	const handleCommit = useCallback(() => {
		const msg = commitMsg.trim();
		if (!msg || notRepo) return;
		const escaped = msg
			.replace(/\\/g, "\\\\")
			.replace(/"/g, '\\"')
			.replace(/`/g, "\\`")
			.replace(/\$/g, "\\$");
		runGitCommand("git commit", `git add -A && git commit -m "${escaped}"`);
		setCommitMsg("");
	}, [commitMsg, notRepo, runGitCommand]);

	/** Shell-quote one repo-relative path for the visible terminal. */
	const quotePath = (path: string) => `'${path.replace(/'/g, `'\\''`)}`;

	const handleUnstage = useCallback(
		(f: ScmFile) => {
			if (notRepo) return;
			runGitCommand("git reset", `git reset HEAD -- ${quotePath(f.path)}`);
		},
		[notRepo, runGitCommand],
	);

	const performOperation = async (action: ScmOperationRequest["action"]) => {
		if (!chat.ready || !chat.state || operationRef.current) return;
		operationRef.current = true;
		const epoch = operationEpoch.current;
		const body: ScmOperationRequest = { clientId: getClientId(), cwd: chat.state.cwd, conversationId: chat.state.conversationId, action, ...(action === "switch" ? { branch: branchSel } : {}) };
		if (action === "switch") branchSelectionEdited.current = false;
		setOperation({ running: true });
		try {
			const response = await fetch(withToken("/api/scm-operation"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
			const result: ScmOperationResult = await response.json();
			if (epoch !== operationEpoch.current) return;
			if (!response.ok) throw Error(result.error || t("scmOperationUnknown"));
			if (result.cwd !== body.cwd || result.conversationId !== body.conversationId) throw Error(t("scmOperationUnknown"));
			setOperation({ running: false, text: result.text });
		} catch (error) {
			if (epoch === operationEpoch.current) setOperation({ running: false, error: error instanceof TypeError ? t("scmOperationUnknown") : (error as Error).message });
		} finally {
			if (epoch === operationEpoch.current) { operationRef.current = false; refresh(false, true); }
		}
	};
	const handleSwitch = () => void performOperation("switch");
	const handlePush = () => void performOperation("push");
	const handlePull = () => void performOperation("pull");
	const openRecoveryTerminal = () => {
		if (!chat.ready || !chat.state) return;
		terminal.create({ id: randomUuid(), workspaceId: chat.state.workspaceId, title: "Git", cwd: chat.state.cwd, cols: 80, rows: 24, running: true, exitCode: null });
		onSwitchToTerminal();
	};

	/** Load the commit graph (lazy — only needed by the history tab). */
	const loadHistory = useCallback(() => {
		if (!sendScm({ type: "scm_history" }, historyReqRef)) {
			historyReqRef.current = -1;
		}
	}, [sendScm]);

	/* ------------------------------------------------------------------ */
	/* lifecycle                                                          */
	/* ------------------------------------------------------------------ */

	// Auto-refresh when the panel becomes visible or the workspace changes
	// (refresh reads the latest cwd, so this also covers project switches).
	useEffect(() => {
		if (active) refresh();
	}, [active, refresh]);

	// Lazy-load the commit graph when the history tab is opened.
	useEffect(() => {
		if (viewMode === "history" && status) loadHistory();
	}, [viewMode, status, loadHistory]);
	const handledCommitJump = useRef<number | null>(null);
	useEffect(() => {
		if (!active || !chat.ready || chat.status !== "open" || !commitToShow || handledCommitJump.current === commitToShow.token) return;
		handledCommitJump.current = commitToShow.token;
		setViewMode("history");
		showCommitDetail({ hash: commitToShow.hash, shortHash: commitToShow.hash, subject: "", author: "", date: "", decorations: "", graph: "" });
	}, [active, chat.ready, chat.status, commitToShow, showCommitDetail]);

	// Server pushed "the watched git dir changed" → re-query (fs.watch makes
	// this instant for CLI/IDE changes; no polling needed when watch works).
	useEffect(() => {
		if (chat.scmDirty > 0 && active) refresh(false, true);
	}, [chat.scmDirty]); // eslint-disable-line react-hooks/exhaustive-deps

	// Poll fallback: fs.watch can fail on some filesystems; also catches
	// changes the watcher missed. Cheap — one execFile batch per interval.
	useEffect(() => {
		if (!active || !chat.ready || chat.status !== "open") return;
		const timer = setInterval(() => {
			if (document.visibilityState === "hidden") return;
			refresh(false, true);
		}, 30_000);
		return () => clearInterval(timer);
	}, [active, chat.ready, chat.status, refresh]);

	// Auto-refresh when a git write command finishes in its terminal tab —
	// the panel updates itself without the user having to switch views or
	// hit refresh. Matches every SCM-generated write op ("git …" titles).
	useEffect(() => {
		const prev = prevTerminalsRef.current;
		prevTerminalsRef.current = chat.terminals;
		if (!active) return;
		const finishedGitWrite = chat.terminals.some((tm) => {
			if (tm.running !== false) return false;
			const wasRunning = prev.find((p) => p.id === tm.id)?.running === true;
			return wasRunning && /^git /.test(tm.title);
		});
		if (finishedGitWrite && chat.ready && chat.status === "open") {
			refresh(false, true);
			// A finished write invalidates the loaded graph too.
			if (viewMode === "history" && status) loadHistory();
		}
	}, [chat.terminals, active, chat.ready, chat.status, refresh, viewMode, status, loadHistory]);

	/* ------------------------------------------------------------------ */
	/* render                                                             */
	/* ------------------------------------------------------------------ */

	const kindLabels: Record<FileKind, string> = {
		staged: t("scmStaged"),
		unstaged: t("scmUnstaged"),
		untracked: t("scmUntracked"),
		both: t("scmStagedUnstaged"),
	};

	const renderDiff = (text: string) => {
		const files = parseUnifiedDiff(text);
		// Git show includes commit metadata before the first patch. Preserve it.
		const patchStart = text.indexOf("diff --git ");
		const metadata = patchStart < 0 ? text : text.slice(0, patchStart).trim();
		return <div className="scm-split-diff">
			{metadata && <pre className="scm-diff-pre">{metadata}</pre>}
			{files.length > 0 && <ScmPatch key={text} files={files} />}
		</div>;
	};

	return (
		<div className="scm-view">
			<div className="scm-header">
				<div className="scm-title-row">
					<span className="scm-title">
						<FiGitBranch />
						{t("scmTitle")}
					</span>
					<div className="scm-view-tabs" role="tablist">
						<button
							type="button"
							role="tab"
							aria-selected={viewMode === "changes"}
							className={viewMode === "changes" ? "active" : ""}
							onClick={() => {
								setViewMode("changes");
								setError(null);
							}}
						>
							{t("scmChanges")}
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={viewMode === "history"}
							className={viewMode === "history" ? "active" : ""}
							onClick={() => {
								setViewMode("history");
								setError(null);
							}}
						>
							{t("scmHistory")}
						</button>
					</div>
						<button
							type="button"
							className="panel-refresh"
							title={t("scmRefreshTip")}
							disabled={busy}
							onClick={() => refresh(true)}
						>
							<FiRefreshCw className={busy ? "scm-spin" : ""} />
						</button>
				</div>

				{operation && <div className="scm-operation" role={operation.error ? "alert" : "status"}>
					<strong>{t(operation.running ? "scmOperationRunning" : operation.error ? "scmOperationFailed" : "scmOperationDone")}</strong>
					{(operation.error || operation.text) && <pre>{operation.error || operation.text}</pre>}
					{operation.error && <button className="btn" disabled={!chat.ready} onClick={openRecoveryTerminal}>{t("scmOperationTerminal")}</button>}
				</div>}

				{/* branch + push/pull */}
				<div className="scm-row">
					<span className="scm-branch-current" title={t("scmCurrentBranch")}>
						<FiGitBranch />
						{status ? (status.detached ? t("scmDetached") : status.branch) : "…"}
						{status?.upstream && (
							<span className="scm-upstream">
								{status.upstreamGone
									? t("scmUpstreamGone")
									: status.ahead > 0 || status.behind > 0
										? t("scmAheadBehind", {
												ahead: status.ahead,
												behind: status.behind,
											})
										: status.upstream}
							</span>
						)}
					</span>
					<select
						className="scm-select"
						aria-label={t("scmSelectBranch")}
						value={branchSel}
						disabled={notRepo || branches.length === 0}
						title={t("scmSwitchBranch")}
						onChange={(e) => { branchSelectionEdited.current = true; setBranchSel(e.target.value); }}
					>
						<option value="" disabled>
							{t("scmSelectBranch")}
						</option>
						{branches.filter((b) => !b.remote).map((b) => (
							<option key={b.name} value={b.name}>
								{b.current ? `* ${b.name}` : b.name}
							</option>
						))}
						{branches.some((b) => b.remote) && (
							<optgroup label={t("scmRemoteBranches")}>
								{branches.filter((b) => b.remote).map((b) => (
									<option key={b.name} value={b.name}>
										{b.name}
									</option>
								))}
							</optgroup>
						)}
					</select>
					<button
						type="button"
						className="btn"
						disabled={!chat.ready || operation?.running || !branchSel || branchSel === status?.branch || notRepo}
						title={t("scmSwitchBranchTip", { branch: branchSel })}
						onClick={handleSwitch}
					>
						<FiGitBranch />
						{t("scmSwitch")}
					</button>
					<button
						type="button"
						className="btn"
						disabled={!chat.ready || operation?.running || !status || status.detached || notRepo}
						title={t("scmPushTip")}
						onClick={handlePush}
					>
						<FiArrowUp />
						{t("scmPush")}
					</button>
					<button
						type="button"
						className="btn"
						disabled={!chat.ready || operation?.running || !status || status.detached || notRepo}
						title={t("scmPullTip")}
						onClick={handlePull}
					>
						<FiArrowDown />
						{t("scmPull")}
					</button>
					<input
						className="scm-commit-input"
						aria-label={t("scmCommitPlaceholder")}
						value={commitMsg}
						placeholder={t("scmCommitPlaceholder")}
						disabled={notRepo}
						onChange={(e) => setCommitMsg(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing) {
								handleCommit();
							}
						}}
					/>
					<button
						type="button"
						className="btn primary"
						disabled={!commitMsg.trim() || notRepo}
						title={t("scmCommitTip")}
						onClick={handleCommit}
					>
						<FiCheck />
						{t("scmCommit")}
					</button>
				</div>
			</div>

			{/* body: files + diff */}
			<div className="scm-body">
				{viewMode === "history" ? (
					<div className="scm-history">
						<div className="scm-files-header">
							<span>{t("scmHistory")}</span>
							{history.length > 0 && (
								<span className="scm-files-count">{history.length}</span>
							)}
						</div>
						<div className="scm-history-list">
							{notRepo ? (
								<div className="scm-empty">{t("scmNotGitRepo")}</div>
							) : !status || historyLoading ? (
								<div className="scm-empty">
									{chat.status === "open" ? t("scmLoading") : t("scmConnecting")}
								</div>
							) : history.length === 0 ? (
								<div className="scm-empty">{t("scmNoHistory")}</div>
							) : (
								history.map((commit) => (
									<button
										key={commit.hash}
										type="button"
										className={`scm-commit ${selectedCommit?.hash === commit.hash ? "active" : ""}`}
										onClick={() => showCommitDetail(commit)}
										title={commit.hash}
									>
										<span className="scm-commit-graph" aria-hidden="true">
											{commit.graph || "* "}
										</span>
										<span className="scm-commit-info">
											<span className="scm-commit-subject">{commit.subject}</span>
											<span className="scm-commit-meta">
												{commit.shortHash} · {commit.author} · {commit.date}
											</span>
											{commit.decorations && (
												<span className="scm-commit-refs">{commit.decorations}</span>
											)}
										</span>
									</button>
								))
							)}
						</div>
					</div>
				) : (
				<div className="scm-files">
					<div className="scm-files-header">
						<span>{t("scmChanges")}</span>
						{status && status.files.length > 0 && (
							<span className="scm-files-count" role="status">{normalizedQuery ? `${filteredFiles.length} / ${status.files.length}` : status.files.length}</span>
						)}
					</div>
					<div className="scm-file-search">
						<FiSearch aria-hidden="true" />
						<input ref={fileSearchRef} type="search" value={fileQuery} aria-label={t("scmSearchFiles")} placeholder={t("scmSearchFiles")} onChange={event => setFileQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setFileQuery(""); } }} />
						{fileQuery && <button type="button" aria-label={t("scmClearSearch")} title={t("scmClearSearch")} onClick={() => { setFileQuery(""); fileSearchRef.current?.focus(); }}><FiX aria-hidden="true" /></button>}
					</div>
					<div className="scm-files-list">
						{notRepo ? (
							<div className="scm-empty">{t("scmNotGitRepo")}</div>
						) : !status ? (
							<div className="scm-empty">
								{chat.status === "open" ? t("scmLoading") : t("scmConnecting")}
							</div>
						) : status.files.length === 0 ? (
							<div className="scm-empty">{t("scmNoChanges")}</div>
						) : filteredFiles.length === 0 ? (
							<div className="scm-empty" role="status">{t("scmNoMatchingFiles")}</div>
						) : (
							filteredFiles.map((f) => {
								const kind = fileKind(f);
								const st = statMap.get(f.path);
								return (
									<div
										key={f.path}
										className={`scm-file ${selected?.path === f.path ? "active" : ""}`}
										title={kindLabels[kind]}
										onClick={() => showFileDiff(f)}
									>
										<span className="scm-file-xy x">
											{kind === "untracked" ? "\u00a0" : f.x !== " " ? f.x : "\u00a0"}
										</span>
										<span className={`scm-file-xy y${kind === "untracked" ? " untracked" : ""}`} aria-label={kind === "untracked" ? t("scmUntracked") : undefined}>
											{kind === "untracked" ? t("scmUntrackedBadge") : f.y !== " " ? f.y : "\u00a0"}
										</span>
										<span className="scm-file-path">{f.path}</span>
										{st && (st.add > 0 || st.del > 0) && (
											<span className="scm-file-stat">
												{st.add > 0 && <span className="add">+{st.add}</span>}
												{st.del > 0 && <span className="del">-{st.del}</span>}
											</span>
										)}
										<span className="scm-file-actions">
											{kind === "staged" || kind === "both" ? (
												<button
													type="button"
													className="scm-act"
													title={t("scmUnstageTip", { path: f.path })}
													onClick={(e) => {
														e.stopPropagation();
														handleUnstage(f);
													}}
												>
													−
												</button>
											) : null}
										</span>
									</div>
								);
							})
						)}
					</div>
				</div>
				)}

				<div className="scm-diff">
					<div className="scm-diff-header">
						<span>
							{viewMode === "history"
								? selectedCommit
									? `${selectedCommit.shortHash} ${selectedCommit.subject}`
									: t("scmCommitDetail")
								: selected
									? selected.path
									: t("scmDiff")}
						</span>
						{(viewMode === "history" ? commitLoading : diffLoading) && (
							<span className="scm-diff-loading">{t("scmLoading")}</span>
						)}
					</div>
					<div className="scm-diff-body">
						{viewMode === "history" ? (
							<>
								{error && <div className="scm-error" role="alert">{error}</div>}
								{!selectedCommit && !error && (
									<div className="scm-empty">{t("scmSelectCommitHint")}</div>
								)}
								{selectedCommit && commitLoading && !error && (
									<div className="scm-empty">{t("scmLoading")}</div>
								)}
								{selectedCommit && !commitLoading && !error && commitDetail
									? renderDiff(commitDetail)
									: null}
							</>
						) : (
							<>
								{error && <div className="scm-error" role="alert">{error}</div>}
								{!selected && !error && (
									<div className="scm-empty">{t("scmSelectFileHint")}</div>
								)}
								{selected && !fileDiff && !error && (
									<div className="scm-empty">{t("scmLoading")}</div>
								)}
								{selected && fileDiff && fileDiff.untracked && (
									<>
										<div className="scm-diff-section">{t("scmUntracked")}</div>
										{fileDiff.untrackedKind === "text" ? (
											fileDiff.untrackedText ? (
												<pre className="scm-diff-pre scm-untracked-content">{fileDiff.untrackedText}</pre>
											) : <div className="scm-empty">{t("scmEmptyFile")}</div>
										) : (
											<div className="scm-empty">{t(fileDiff.untrackedKind === "directory" ? "scmUntrackedDirectory" : "scmUntrackedBinary")}</div>
										)}
										{fileDiff.untrackedTruncated && <div className="scm-empty">{t("scmPreviewTruncated")}</div>}
									</>
								)}
								{selected && fileDiff && !fileDiff.untracked && (
									<>
										{fileDiff.staged && (
											<>
												<div className="scm-diff-section">{t("scmStaged")}</div>
												{renderDiff(fileDiff.staged)}
											</>
										)}
										{fileDiff.worktree && (
											<>
												<div className="scm-diff-section">{t("scmUnstaged")}</div>
												{renderDiff(fileDiff.worktree)}
											</>
										)}
										{!fileDiff.staged && !fileDiff.worktree && (
											<div className="scm-empty">{t("scmNoDiff")}</div>
										)}
									</>
								)}
							</>
						)}
					</div>
				</div>
			</div>

			<div className="scm-hint">
				<FiTerminal />
				<span>{t("scmRunsInTerminal")}</span>
				<button type="button" className="scm-goto-term" onClick={onSwitchToTerminal}>
					{t("scmViewTerminal")}
				</button>
			</div>
		</div>
	);
}

/** A Git patch can be inspected without opening or changing Chat Review. */
function ScmPatch({ files }: { files: ReturnType<typeof parseUnifiedDiff> }) {
	const t = useT();
	const [gaps, setGaps] = useState(new Set<string>());
	const [all, setAll] = useState(false);
	return <section className="change-summary change-summary-inline">
		<header><strong>{t(files.length === 1 ? "changesSummaryOne" : "changesSummary", { n: files.length })}</strong><ChangeCounts files={files} /></header>
		{(all ? files : files.slice(0, 6)).map(file => <details key={file.path} open>
			<summary className="change-summary-file"><FileName file={file} /><ChangeCounts files={[file]} /></summary>
			<ChangeDiff file={file} gaps={gaps} expandGap={id => setGaps(prev => new Set(prev).add(id))} />
		</details>)}
		{!all && files.length > 6 && <button type="button" className="changes-more" onClick={() => setAll(true)}>{t(files.length === 7 ? "oneMoreFile" : "changesMore", { n: files.length - 6 })}</button>}
	</section>;
}
