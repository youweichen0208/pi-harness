import { useEffect, useRef, useState } from "react";
import { FiArrowDown, FiArrowUp, FiCheck, FiChevronDown, FiChevronRight, FiChevronsDown, FiChevronsUp, FiExternalLink, FiGitBranch, FiGitCommit, FiGitPullRequest, FiMinus, FiMoreVertical, FiPlus, FiRefreshCw, FiX } from "react-icons/fi";
import type { ClientMessage, ReviewCommand, ReviewInfo, ReviewResult, ScmOperationRequest, ScmOperationResult } from "../types";
import { getClientId, type ChatState } from "../use-chat";
import { useT } from "../i18n";
import { withToken } from "../auth-token";
import { parseUnifiedDiff } from "../changes";
import { Dropdown, DropdownItem } from "./Dropdown";
import { ChangeDiff } from "./ChangeDiff";
import { FileName } from "./ChatFile";

type Mode = "commit" | "pr" | "sync" | "committed" | "created";
type SyncCommand = Pick<ScmOperationRequest, "action" | "branch">;
type Action = ReviewCommand | SyncCommand;
type Response = ReviewResult & ScmOperationResult;
type PrDraft = Pick<Extract<ReviewCommand, { action: "create-pr" }>, "repository" | "branch" | "base" | "title" | "body" | "draft">;

export interface ReviewWorkspace {
	cwd: string;
	conversationId: string;
	ready: boolean;
	refresh: () => void;
	onTerminal: () => void;
	results: ChatState["scmPanelResults"];
	send: (message: ClientMessage) => boolean;
}

async function request(workspace: ReviewWorkspace, command: Action, t: ReturnType<typeof useT>, signal?: AbortSignal): Promise<Response> {
	const { cwd, conversationId } = workspace;
	const sync = ["switch", "push", "pull"].includes(command.action);
	const response = await fetch(withToken(sync ? "/api/scm-operation" : "/api/scm-review"), {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ clientId: getClientId(), cwd, conversationId, ...command }), signal,
	});
	if (!sync && response.status === 404) throw Error(t("reviewOldServer"));
	const data: Response = await response.json();
	if (response.status === 409) throw Error(t("reviewStale"));
	if (data.cwd !== cwd || data.conversationId !== conversationId) throw Error(t("scmOperationUnknown"));
	if (!response.ok || data.error) {
		const error = data.error === "GH_UNAVAILABLE" ? t("reviewNoGh")
			: data.error === "BASE_UNAVAILABLE" ? t("reviewMissingBase")
			: data.error === "REMOTE_CHANGED" ? t("reviewRemoteChanged")
			: data.error === "NO_PR_CHANGES" ? t("reviewNoCommits")
			: data.error === "REVIEW_CHANGED" || data.error === "REVIEW_BLOCKED" ? t("reviewStale")
			: data.error || t("scmOperationUnknown");
		throw Error(data.pushed ? `${t("reviewPublishedError")} ${error}` : error);
	}
	return data;
}

function errorText(error: unknown, t: ReturnType<typeof useT>) {
	return error instanceof TypeError || error instanceof SyntaxError || !(error instanceof Error) ? t("scmOperationUnknown") : error.message;
}

export function ReviewActions({ workspace, clean, showCommit, comparisonBase, notRepo, canFold, collapse, toggleFiles }: {
	workspace: ReviewWorkspace; clean: boolean; showCommit: boolean; comparisonBase?: string; notRepo: boolean;
	canFold: boolean; collapse: boolean; toggleFiles: () => void;
}) {
	const t = useT();
	const [menu, setMenu] = useState<"commit" | "more">();
	const [mode, setMode] = useState<Mode>();
	const [prepare, setPrepare] = useState(false);
	const [message, setMessage] = useState("");
	const [commit, setCommit] = useState("");
	const [pull, setPull] = useState<ReviewResult>();
	const [prDraft, setPrDraft] = useState<PrDraft>();
	const [info, setInfo] = useState<ReviewInfo>();
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [loading, setLoading] = useState(false);
	const [busy, setBusy] = useState(false);
	const running = useRef(false);
	const [revision, setRevision] = useState(0);
	const dialog = useRef<HTMLDialogElement>(null);
	const { cwd, conversationId, ready, results, refresh, onTerminal } = workspace;
	const status = results.status?.cwd === cwd ? results.status : undefined;
	const start = (next: Mode, preparePr = false) => {
		setMenu(undefined); setMode(next); setPrepare(preparePr);
		setError(""); setNotice(""); setInfo(undefined);
		if (next === "sync") refresh();
	};
	const close = () => {
		if (running.current) return;
		setMode(undefined); setCommit(""); setPrDraft(undefined);
	};
	const visible = !!mode;
	useEffect(() => {
		const element = dialog.current;
		if (!visible || !element) return;
		element.showModal();
		return () => element.close();
	}, [visible]);
	useEffect(() => {
		if ((mode !== "commit" && mode !== "pr") || !ready) return;
		const controller = new AbortController();
		setLoading(true);
		setInfo(undefined);
		request(workspace, { action: "info" }, t, controller.signal).then(response => {
			if (!controller.signal.aborted) setInfo(response.info);
		}).catch(e => {
			if (!controller.signal.aborted) setError(errorText(e, t));
		}).finally(() => {
			if (!controller.signal.aborted) setLoading(false);
		});
		return () => controller.abort();
	}, [mode, cwd, conversationId, revision, ready, t]);

	const run = async (cmd: Action) => {
		if (!ready || running.current) return;
		running.current = true; setBusy(true); setError(""); setNotice("");
		try {
			const result = await request(workspace, cmd, t);
			switch (cmd.action) {
				case "commit":
					if (!result.commit) throw Error(t("scmOperationUnknown"));
					setMessage(""); setCommit(result.commit);
					start(prepare ? "pr" : "committed");
					break;
				case "create-pr":
					if (!result.url) throw Error(t("scmOperationUnknown"));
					setPull(result); start("created");
					break;
				case "stage":
				case "unstage":
					setRevision(n => n + 1);
					break;
				default:
					setNotice(result.text || t("scmOperationDone"));
			}
		} catch (e) {
			setError(errorText(e, t));
		} finally {
			running.current = false; setBusy(false);
			refresh();
		}
	};
	const prFirst = clean || !showCommit;
	const disabled = busy || !ready;
	const title = mode === "sync" ? t("reviewSync") : mode === "pr" ? t("reviewCreatePr") : mode === "committed" ? t("reviewLocalSuccess", { hash: commit.slice(0, 8) })
		: mode === "created" ? (pull?.existing ? t("reviewExisting") : t("reviewCreated")) : prepare ? t("reviewCommitPr") : t("reviewInProgress");
	return <>
		{!notRepo && <div className="review-split">
			<button className="review-main-action" type="button" title={t(prFirst ? "reviewCreatePr" : "scmCommit")} disabled={!ready} onClick={() => start(prFirst ? "pr" : "commit")}>
				{prFirst ? <FiGitPullRequest /> : <FiGitCommit />}<span>{prFirst ? t("reviewCreatePr") : t("scmCommit")}</span>
			</button>
			<Dropdown keyboardNavigation disabled={!ready} open={menu === "commit"} onOpenChange={open => setMenu(open ? "commit" : undefined)}
				triggerTitle={t("reviewCommitOptions")} trigger={<span className="visually-hidden">{t("reviewCommitOptions")}</span>} menuClassName="review-menu">
				<DropdownItem onClick={() => start("commit")}><FiGitCommit />{t("scmCommit")}</DropdownItem>
				<DropdownItem onClick={() => start("commit", true)}><FiCheck />{t("reviewCommitPr")}</DropdownItem>
				<DropdownItem onClick={() => start("pr")}><FiGitPullRequest />{t("reviewCreatePr")}</DropdownItem>
			</Dropdown>
		</div>}
		<Dropdown keyboardNavigation open={menu === "more"} onOpenChange={open => setMenu(open ? "more" : undefined)} triggerClassName="review-options"
			triggerTitle={t("reviewOptions")} trigger={<><FiMoreVertical /><span className="visually-hidden">{t("reviewOptions")}</span></>} menuClassName="review-menu">
			{!notRepo && <DropdownItem disabled={!ready} onClick={() => start("sync")}><FiGitBranch />{t("reviewSync")}</DropdownItem>}
			{!notRepo && <DropdownItem disabled={!ready} onClick={() => { setMenu(undefined); refresh(); }}><FiRefreshCw />{t("refresh")}</DropdownItem>}
			<DropdownItem disabled={!canFold} onClick={() => { setMenu(undefined); toggleFiles(); }}>{collapse ? <FiChevronsUp /> : <FiChevronsDown />}{t(collapse ? "reviewCollapse" : "reviewExpand")}</DropdownItem>
		</Dropdown>
		{mode && <dialog ref={dialog} className="review-dialog" aria-labelledby="review-action-title" aria-busy={busy}
			onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === dialog.current) close(); }}
			onKeyDown={event => event.stopPropagation()}>
			<div className="review-sheet">
				<header>
					{mode === "sync" ? <FiGitBranch /> : mode === "pr" || mode === "created" ? <FiGitPullRequest /> : <FiGitCommit />}
					<h2 id="review-action-title">{title}</h2>
					<button type="button" className="review-icon" disabled={busy} aria-label={t("close")} onClick={close}><FiX /></button>
				</header>
				{mode === "pr" && commit && <p className="review-commit-success" role="status"><FiCheck />{t("reviewLocalSuccess", { hash: commit.slice(0, 8) })}</p>}
				{mode === "sync" && <SyncActions status={status} disabled={disabled} run={run} />}
				{(mode === "commit" || mode === "pr") && (!ready ? <p>{t("scmConnecting")}</p> : loading ? <p role="status">{t("changesLoading")}</p>
					: info && (mode === "commit" ? <CommitForm workspace={workspace} info={info} message={message} setMessage={setMessage} disabled={disabled} run={run} />
						: <PullRequestForm info={info} comparisonBase={comparisonBase} bases={status?.branches?.map(b => b.name) ?? []}
							saved={prDraft} onChange={setPrDraft} disabled={disabled} run={run} />))}
				{mode === "committed" && <><p>{t("reviewLocalNote")}</p><footer>
					<button type="button" onClick={close}>{t("done")}</button>
					<button type="button" className="review-primary" onClick={() => start("pr")}><FiGitPullRequest />{t("reviewCreatePr")}</button>
				</footer></>}
				{mode === "created" && <footer>
					<button type="button" onClick={close}>{t("done")}</button>
					<a className="review-primary" href={pull?.url} target="_blank" rel="noopener noreferrer">{t("reviewOpenPr")} <FiExternalLink /></a>
				</footer>}
				{busy && <p role="status">{t("reviewWorking")}</p>}
				{notice && <p className="review-notice" role="status">{notice}</p>}
				{error && <div className="review-failure"><p role="alert">{error}</p><footer>
					<button type="button" onClick={() => { close(); onTerminal(); }}>{t("scmOperationTerminal")}</button>
					<button type="button" disabled={disabled} onClick={() => { setError(""); refresh(); setRevision(n => n + 1); }}><FiRefreshCw />{t("refresh")}</button>
				</footer></div>}
			</div>
		</dialog>}
	</>;
}

type FormControls = { disabled: boolean; run: (command: Action) => void };

function CommitForm({ workspace, info, message, setMessage, disabled, run }: FormControls & {
	workspace: ReviewWorkspace; info: ReviewInfo; message: string; setMessage: (message: string) => void;
}) {
	const t = useT();
	const [query, setQuery] = useState("");
	const [detail, setDetail] = useState<{ path: string; staged: boolean; id: number }>();
	const staged = info.files.filter(f => f.staged), unstaged = info.files.filter(f => f.unstaged);
	const block = info.outsideStaged ? t("reviewOutside") : info.files.some(f => f.conflict) ? t("reviewConflict") : "";
	const result = workspace.results.filediff;
	const [gaps, setGaps] = useState<Set<string>>(new Set());
	const show = (path: string, staged: boolean) => {
		if (detail?.path === path && detail.staged === staged) { setDetail(undefined); return; }
		const id = ++fileRequest;
		if (workspace.send({ type: "scm_filediff", path, reqId: id })) {
			setGaps(new Set()); setDetail({ path, staged, id });
		}
	};
	const list = (isStaged: boolean) => {
		const files = isStaged ? staged : unstaged;
		const visible = files.filter(file => file.path.toLowerCase().includes(query.toLowerCase()));
		const action = isStaged ? "unstage" : "stage";
		if (!visible.length) return null;
		return <section className="review-selection">
			<header><strong>{t(isStaged ? "scmStaged" : "scmUnstaged")} · {files.length}</strong>
				{!query && <button type="button" disabled={disabled} onClick={() => run({ action, revision: info.revision })}>{t(isStaged ? "reviewUnstageAll" : "reviewStageAll")}</button>}
			</header>
			{visible.map(file => {
				const open = detail?.path === file.path && detail.staged === isStaged;
				const data = open && result?.cwd === workspace.cwd && result.reqId === detail.id ? result : undefined;
				const patch = data && (isStaged ? data.stagedText : data.worktreeText);
				const label = t(isStaged ? "scmUnstageTip" : "scmStageTip", { path: file.path });
				return <div key={file.path}>
					<div className="review-selection-row">
						<button type="button" aria-expanded={open} onClick={() => show(file.path, isStaged)}>
							{open ? <FiChevronDown /> : <FiChevronRight />}<FileName file={file} />
						</button>
						<button className="review-icon" type="button" title={label} aria-label={label} disabled={disabled} onClick={() => run({ action, revision: info.revision, path: file.path })}>
							{isStaged ? <FiMinus /> : <FiPlus />}
						</button>
					</div>
					{open && <div className="review-staged-diff">
						{!data ? t("changesLoading") : data.error ? <p role="alert">{data.error}</p> : patch
							? parseUnifiedDiff(patch).map(f => <ChangeDiff key={f.path} file={f} gaps={gaps} expandGap={key => setGaps(prev => new Set([...prev, key]))} />)
							: data.untracked ? <><pre>{data.untrackedKind === "binary" ? t("scmUntrackedBinary") : data.untrackedKind === "directory" ? t("scmUntrackedDirectory") : data.untrackedText || t("scmEmptyFile")}</pre>{data.untrackedTruncated && t("scmPreviewTruncated")}</>
							: t("scmNoDiff")}
					</div>}
				</div>;
			})}
		</section>;
	};
	if (!info.files.length) return <p>{block || t("scmNoChanges")}</p>;
	return <form onSubmit={event => {
		event.preventDefault();
		if (!disabled && message.trim() && !block) run({ action: "commit", message, revision: info.revision, scope: staged.length ? "staged" : "all" });
	}}>
		<div className="review-branch"><FiGitBranch />{info.branch || t("scmDetached")}</div>
		<textarea autoFocus required disabled={disabled} rows={3} maxLength={8192} placeholder={t("scmCommitPlaceholder")} aria-label={t("scmCommitPlaceholder")}
			value={message} onChange={e => setMessage(e.target.value)} onKeyDown={e => {
				if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) e.currentTarget.form?.requestSubmit();
			}} />
		{info.files.length > 5 && <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t("scmSearchFiles")} aria-label={t("scmSearchFiles")} />}
		<div className="review-index">
			{list(true)}{list(false)}
			{query && !info.files.some(f => f.path.toLowerCase().includes(query.toLowerCase())) && <p>{t("scmNoMatchingFiles")}</p>}
		</div>
		<p className="review-hint" role={block ? "alert" : undefined}>{block || t(staged.length ? "reviewStagedHint" : "reviewAllHint")}</p>
		<footer><button type="submit" className="review-primary" disabled={disabled || !message.trim() || !!block}>
			<FiGitCommit />{t(staged.length ? "reviewCommitStaged" : "reviewCommitAll", { n: staged.length || info.files.length })}
		</button></footer>
	</form>;
}

let fileRequest = 0;

function PullRequestForm({ info, bases, comparisonBase, saved, onChange, disabled, run }: FormControls & {
	info: ReviewInfo; bases: string[]; comparisonBase?: string; saved?: PrDraft; onChange: (draft: PrDraft) => void;
}) {
	const t = useT();
	const { repository, head, branch, published } = info;
	const options = [...new Set(bases.map(name => name.replace(/^origin\//, "")).filter(name => name !== branch && name !== "HEAD"))];
	if (!head || !branch) return <p>{t("reviewNoHead")}</p>;
	if (!repository) return <p>{t("reviewNoRemote")}</p>;
	const selected = comparisonBase?.replace(/^origin\//, "");
	const defaultBase = selected && selected !== branch && selected !== "HEAD" ? selected
		: info.defaultBase || ["main", "master", "develop"].find(name => options.includes(name)) || "";
	// Refresh can replace the reviewed commit. Only carry user-entered fields across,
	// and only while the destination repository and source branch stay the same.
	const fields = saved?.repository === repository && saved.branch === branch ? saved
		: { repository, branch, base: defaultBase, title: info.subject, body: "", draft: false };
	const { base, title, body, draft } = fields;
	const blocked = disabled || !title.trim() || !base.trim() || base.trim() === branch;
	const publish = () => run({ action: "create-pr", ...fields, head, push: !published });
	// Require activation of the publish button. Enter in a field must not push.
	return <form onSubmit={e => e.preventDefault()}>
		<strong className="review-repo">{repository}</strong>
		<div className="review-branches">
			<label>{t("reviewBase")}<input required list="review-targets" value={base} disabled={disabled} onChange={e => onChange({ ...fields, base: e.target.value })} /></label>
			<span aria-hidden="true">←</span>
			<label>{t("reviewHead")}<input readOnly value={branch} title={branch} /></label>
		</div>
		<datalist id="review-targets">{options.map(name => <option key={name} value={name} />)}</datalist>
		{base.trim() === branch && <p role="alert">{t("reviewSameBranch")}</p>}
		<label>{t("reviewTitle")}<input required disabled={disabled} maxLength={256} value={title} onChange={e => onChange({ ...fields, title: e.target.value })} /></label>
		<label>{t("reviewBody")}<textarea disabled={disabled} rows={5} maxLength={15000} placeholder={t("reviewBodyPlaceholder")} value={body} onChange={e => onChange({ ...fields, body: e.target.value })} /></label>
		<label className="review-checkbox"><input type="checkbox" checked={draft} disabled={disabled} onChange={e => onChange({ ...fields, draft: e.target.checked })} />{t("reviewDraft")}</label>
		<p className="review-hint"><code>{head.slice(0, 8)}</code> · {published ? t("reviewPublishedHint") : t("reviewPushHint", { branch, repo: repository })} {info.files.length > 0 && t("reviewCommittedOnly")}</p>
		<footer>
			<button type="button" onClick={publish} disabled={blocked} className="review-primary">
				<FiGitPullRequest />{t(published ? "reviewCreatePr" : "reviewPushPr")}
			</button>
		</footer>
	</form>;
}

function SyncActions({ status, disabled, run }: FormControls & { status: ChatState["scmPanelResults"]["status"] }) {
	const t = useT();
	const [branch, setBranch] = useState("");
	if (!status) return <p>{t("changesLoading")}</p>;
	if (!status.ok) return <p role="alert">{status.error}</p>;
	const branches = status.branches?.filter(b => !b.current && !b.name.endsWith("/HEAD")) ?? [];
	const option = ({ name }: { name: string }) => <option key={name} value={name}>{name}</option>;
	return <>
		<div className="review-branch"><FiGitBranch />{status.detached ? t("scmDetached") : status.branch}
			{status.upstream && <span>{status.upstreamGone ? t("scmUpstreamGone") : t("scmAheadBehind", { ahead: status.ahead ?? 0, behind: status.behind ?? 0 })} · {status.upstream}</span>}
		</div>
		<div className="review-switch">
			<select aria-label={t("scmSelectBranch")} disabled={disabled} value={branch} onChange={e => setBranch(e.target.value)}>
				<option value="">{t("scmSelectBranch")}</option>
				{branches.filter(b => !b.remote).map(option)}
				{branches.some(b => b.remote) && <optgroup label={t("scmRemoteBranches")}>{branches.filter(b => b.remote).map(option)}</optgroup>}
			</select>
			<button type="button" disabled={disabled || !branch} onClick={() => { run({ action: "switch", branch }); setBranch(""); }}>{t("scmSwitch")}</button>
		</div>
		{status.worktreesError && <p>{t("scmWorktreesFailed")} {status.worktreesError}</p>}
		{!!status.worktrees?.length && <details className="review-worktrees">
			<summary>{t("scmWorktrees", { n: status.worktrees.length })}</summary>
			<p>{t("scmWorktreesHint")}</p>
			{status.worktrees.map(tree => <div key={tree.path}><strong>{tree.branch ?? t("scmDetached")}{tree.current && ` · ${t("scmWorktreeCurrent")}`}</strong><p>{tree.path}</p></div>)}
		</details>}
		<footer>
			<button type="button" disabled={disabled} onClick={() => run({ action: "pull" })}><FiArrowDown />{t("scmPull")}</button>
			<button type="button" disabled={disabled} onClick={() => run({ action: "push" })}><FiArrowUp />{t("scmPush")}</button>
		</footer>
	</>;
}
