import { useEffect, useState } from "react";
import { FiCornerUpLeft, FiTrash2 } from "react-icons/fi";
import { useT } from "../i18n";
import type { WikiDeletion, WikiDeletionPreview } from "../types";
import { WikiRequestError, wikiRequest } from "../wiki-api";
import { WikiDialog } from "./WikiDialog";

export type DeleteTarget = Pick<WikiDeletion, "kind" | "path"> & { name: string };
function DeletionSize({ item }: { item: WikiDeletion }) {
	const t = useT();
	const size = item.bytes < 1024 ? item.bytes + " B" : item.bytes < 1024 * 1024
		? Math.ceil(item.bytes / 1024) + " KiB" : (item.bytes / 1024 / 1024).toFixed(1) + " MiB";
	return <span>{t("wikiDeleteScope", { files: item.files, folders: item.folders })} · {size}</span>;
}

export function WikiDeleteDialog({ cwd, conversationId, target, busy, onPrepare, onDelete, onClose }: {
	cwd: string; conversationId: string; target: DeleteTarget; busy: boolean;
	onPrepare?: () => Promise<boolean>; onDelete: (version: string) => Promise<void>; onClose: () => void;
}) {
	const t = useT();
	const [preview, setPreview] = useState<WikiDeletionPreview>();
	const [error, setError] = useState("");
	const [attempt, setAttempt] = useState(0);
	const title = t(target.kind === "directory" ? "wikiDeleteFolder" : "wikiDeleteFile");
	const message = (e: unknown, checking: boolean) => {
		if (e instanceof WikiRequestError) {
			if (e.detail.code === "deletion_limit") return t("wikiDeleteLimit");
			if (e.detail.code === "deletion_changed") return t("wikiDeleteChanged");
			if (e.detail.code === "deletion_protected" || /read-only/i.test(e.message)) return t("wikiDeleteProtected");
		}
		return t(checking ? "wikiDeletePreviewFailed" : "wikiDeleteFailed");
	};
	useEffect(() => {
		const controller = new AbortController();
		const check = async () => {
			setPreview(undefined); setError("");
			if (onPrepare && !await onPrepare()) {
				if (!controller.signal.aborted) setError(t("wikiDeleteSaveFailed"));
				return;
			}
			if (controller.signal.aborted) return;
			const result = await wikiRequest<WikiDeletionPreview>(cwd, "delete-preview", { path: target.path, kind: target.kind, conversationId }, controller.signal);
			if (!controller.signal.aborted) setPreview(result);
		};
		void check().catch(e => { if (!controller.signal.aborted) setError(message(e, true)); });
		return () => controller.abort();
	}, [cwd, conversationId, target, attempt, onPrepare]);
	const confirm = async () => {
		if (busy || !preview || error) return;
		try { await onDelete(preview.version); }
		catch (e) { setPreview(undefined); setError(message(e, false)); }
	};
	return <WikiDialog className="wiki-confirm wiki-entry-delete-dialog" label={title} onClose={() => { if (!busy) onClose(); }}>
		<h2>{title}</h2>
		<p>{t(target.kind === "directory" ? "wikiDeleteFolderHint" : "wikiDeleteFileHint", { name: target.name })}</p>
		<code className="wiki-delete-path">{target.path}</code>
		{error ? <p className="wiki-delete-error" role="alert">{error}</p> : <>
			<p role="status">{preview ? <DeletionSize item={preview} /> : t("wikiDeleteReview")}</p>
			<p>{t("wikiDeleteRecovery")}</p>
		</>}
		<div>
			<button type="button" disabled={busy} onClick={onClose}>{t("cancel")}</button>
			{error ? <button onClick={() => setAttempt(n => n + 1)}>{t("wikiDeleteRetry")}</button>
				: <button type="button" disabled={busy || !preview} onClick={() => void confirm()}>{busy ? t("wikiDeleting") : t("delete")}</button>}
		</div>
	</WikiDialog>;
}

export function WikiDeletionRecord({ deletion, at, disabled, onRestore }: {
	deletion: WikiDeletion; at: number; disabled: boolean; onRestore: (asCopy: boolean) => Promise<void>;
}) {
	const t = useT();
	const [error, setError] = useState<"exists" | "failed" | null>(null);
	const recover = async () => {
		try { await onRestore(error === "exists"); }
		catch (e) { setError(e instanceof WikiRequestError && e.detail.code === "restore_exists" ? "exists" : "failed"); }
	};
	return <div className="wiki-revision-card wiki-deletion">
		<div className="wiki-revision-title"><span className="wiki-avatar"><FiTrash2 /></span>
			<div><strong>{t("wikiDeleteRecord", { path: deletion.path })}</strong>
				<small>{new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · <DeletionSize item={deletion} /></small>
			</div>
		</div>
		{deletion.restoredPath ? <p role="status">{t("wikiRestoredPath", { path: deletion.restoredPath })}</p> : <>
			{error && <p role="alert">{t(error === "exists" ? "wikiRestoreInUse" : "wikiRestoreFailure")}</p>}
			<div className="wiki-revision-actions">
				<button disabled={disabled} onClick={() => void recover()}><FiCornerUpLeft />{t(error === "exists" ? "wikiRestoreCopy" : "wikiRecoverDeletion")}</button>
			</div>
		</>}
	</div>;
}
