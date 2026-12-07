import type { ReactNode } from "react";
import { FiChevronRight } from "react-icons/fi";

export function ToolCardHeader({ open, disabled, onToggle, children, trailing }: {
	open: boolean;
	disabled?: boolean;
	onToggle: () => void;
	children: ReactNode;
	trailing?: ReactNode;
}) {
	return <div className="change-card-head tool-card-head">
		<button type="button" className="change-card-toggle" aria-expanded={disabled ? undefined : open} disabled={disabled} onClick={onToggle}>
			{!disabled && <FiChevronRight className={open ? "open" : ""} aria-hidden="true" />}
			{children}
		</button>
		{trailing}
	</div>;
}
