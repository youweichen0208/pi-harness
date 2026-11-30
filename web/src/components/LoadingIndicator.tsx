import { useT } from "../i18n";

/** Shared page/document loading mark; the label remains available to assistive technology. */
export function LoadingIndicator({ label, compact = false }: { label?: string; compact?: boolean }) {
	const t = useT();
	return <span className={`loading-indicator${compact ? " compact" : ""}`} role="status" aria-label={label ?? t("loading")}>
		<span className="loading-dots" aria-hidden="true"><i /><i /><i /><i /></span>
	</span>;
}
