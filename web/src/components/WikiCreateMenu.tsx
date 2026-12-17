import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { FiFileText, FiFolder, FiMoreHorizontal, FiPlus, FiTrash2 } from "react-icons/fi";
import { useT } from "../i18n";
import type { WikiEntry } from "../types";

/** One button per row. Shift+F10 on the tree item opens the same actions. */
export function WikiCreateMenu({ disabled, entry, onChoose, onDelete }: {
	disabled: boolean;
	entry?: WikiEntry;
	onChoose: (kind: "markdown" | "directory") => void;
	onDelete?: () => void;
}) {
	const t = useT(), id = useId();
	const root = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const moveFocus = useRef(false);
	const [above, setAbove] = useState(false);
	const label = entry ? t("wikiEntryActions", { name: entry.name }) : t("wikiNewEntry");
	const close = () => {
		const el = root.current;
		const target = entry ? el?.closest(".wiki-tree-row")?.querySelector<HTMLElement>(".wiki-tree-main") : el?.querySelector("button");
		setOpen(false);
		target?.focus({ preventScroll: true });
	};
	useLayoutEffect(() => {
		if (!open) return;
		if (disabled) { setOpen(false); return; }
		const tree = root.current?.closest(".wiki-tree");
		const menu = root.current?.querySelector<HTMLElement>(".wiki-new-list");
		if (moveFocus.current) {
			moveFocus.current = false;
			menu?.querySelector("button")?.focus({ preventScroll: true });
		}
		if (tree && root.current && menu) {
			const bounds = tree.getBoundingClientRect(), anchor = root.current.getBoundingClientRect();
			const below = bounds.bottom - anchor.bottom;
			setAbove(below < menu.offsetHeight && anchor.top - bounds.top > below);
		}
	}, [open, disabled]);
	useEffect(() => {
		if (!open) return;
		const outside = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [open]);
	const choices = [
		{ kind: "markdown", label: "Markdown", suffix: ".md", Icon: FiFileText, color: "document" },
		{ kind: "directory", label: t("wikiFolder"), suffix: "", Icon: FiFolder, color: "folder" },
	] as const;
	return <div className="wiki-tree-new" ref={root}
		onPointerEnter={e => { if (!entry && !disabled && e.pointerType === "mouse") setOpen(true); }}
		onPointerLeave={e => { if (!entry && e.pointerType === "mouse" && !root.current?.querySelector(".wiki-new-list :focus")) setOpen(false); }}
		onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
		onKeyDown={e => {
			if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); close(); }
			if (["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
				e.preventDefault(); e.stopPropagation();
				const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".wiki-new-list button")];
				if (!items.length) { moveFocus.current = true; setOpen(true); return; }
				const i = items.indexOf(document.activeElement as HTMLButtonElement);
				items[e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length].focus();
			}
		}}>
		<button type="button" className={entry ? "wiki-entry-menu" : undefined} tabIndex={entry ? -1 : 0}
			aria-label={label} title={entry ? label + " · Shift+F10" : label} disabled={disabled} aria-expanded={open && !disabled} aria-controls={open && !disabled ? id : undefined}
			onClick={e => {
				if (open && (entry || !e.detail)) { close(); return; }
				moveFocus.current = !e.detail;
				setOpen(true);
			}}>
			{entry ? <FiMoreHorizontal aria-hidden="true" /> : <><FiPlus aria-hidden="true" />{t("wikiNewEntry")}</>}
		</button>
		{open && !disabled && <div id={id} className="wiki-new-list" data-above={above || undefined} role="group" aria-label={label}>
			{(!entry || entry.kind === "directory") && choices.map(({ kind, label, suffix, Icon, color }) => <button type="button" key={kind} onClick={() => { setOpen(false); onChoose(kind); }}>
				<Icon className={`tree-entry-icon tree-icon-${color}`} aria-hidden="true" /><span>{label}</span>{suffix && <small>{suffix}</small>}
			</button>)}
			{entry && onDelete && <button type="button" className="wiki-entry-remove" onClick={() => { close(); onDelete(); }}>
				<FiTrash2 />{t(entry.kind === "directory" ? "wikiDeleteFolder" : "wikiDeleteFile")}
			</button>}
		</div>}
	</div>;
}
