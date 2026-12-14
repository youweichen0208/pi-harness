import { useState, type ReactNode } from "react";
import { useT } from "../i18n";

const storageKey = "pi-harness:files-share";
const defaultShare = 52;
const minShare = 25;
const maxShare = 75;

function readShare() {
	try {
		const share = Number(localStorage.getItem(storageKey));
		if (Number.isInteger(share) && share >= minShare && share <= maxShare) return share;
	} catch { /* Preferences are optional. */ }
	return defaultShare;
}

// Keep the same children when crossing the dock/drawer breakpoint. Only this
// grid needs to render while dragging, even with a large expanded file tree.
export function WorkspacePanes({ split, filesId, files, tasks }: {
	split: boolean;
	filesId: string;
	files: ReactNode;
	tasks: ReactNode;
}) {
	const t = useT();
	const [share, setShare] = useState(readShare);
	const save = (value: number) => {
		setShare(value);
		try { localStorage.setItem(storageKey, String(value)); } catch { /* Keep the in-memory size. */ }
	};
	return <div className="workspace-panes" data-split={split || undefined}
		style={split ? { gridTemplateRows: `minmax(min(150px, 40%), ${share}fr) 9px minmax(min(130px, 40%), ${100 - share}fr)` } : undefined}>
		{files}
		{split && <div className="workspace-splitter" role="separator" aria-orientation="horizontal"
			aria-controls={filesId} aria-label={t("resizeWorkspacePanes")} title={t("resizeWorkspacePanes")}
			aria-valuemin={minShare} aria-valuemax={maxShare} aria-valuenow={share} tabIndex={0}
			onDoubleClick={() => save(defaultShare)}
			onKeyDown={event => {
				const next = event.key === "ArrowUp" ? Math.max(minShare, share - 5)
					: event.key === "ArrowDown" ? Math.min(maxShare, share + 5)
					: event.key === "Home" ? minShare : event.key === "End" ? maxShare
					: event.key === "Enter" ? defaultShare : undefined;
				if (next === undefined) return;
				event.preventDefault();
				save(next);
			}}
			onPointerDown={event => {
				if (event.button !== 0 || !event.isPrimary) return;
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerMove={event => {
				const handle = event.currentTarget;
				if (!handle.hasPointerCapture(event.pointerId)) return;
				const { top, height } = handle.parentElement!.getBoundingClientRect();
				if (height <= handle.offsetHeight) return;
				const ratio = (event.clientY - top - handle.offsetHeight / 2) / (height - handle.offsetHeight);
				setShare(Math.min(maxShare, Math.max(minShare, Math.round(100 * ratio))));
			}}
			onLostPointerCapture={() => save(share)}
		/>}
		{tasks}
	</div>;
}
