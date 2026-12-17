import type { ReactNode } from "react";
import { useDialogFocus } from "../use-dialog-focus";

/** The native top layer keeps keyboard focus and pointer input inside the active sheet. */
export function WikiDialog({ label, className, onClose, children }: {
	label: string; className: string; onClose: () => void; children: ReactNode;
}) {
	const dialog = useDialogFocus<HTMLDialogElement>();
	return <dialog className={`wiki-dialog ${className}`} ref={dialog} aria-label={label}
		onCancel={e => { e.preventDefault(); onClose(); }}
		onClick={event => {
			if (event.target !== event.currentTarget) return;
			const box = event.currentTarget.getBoundingClientRect();
			if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
		}} onKeyDown={e => e.stopPropagation()}>
		{children}
	</dialog>;
}
