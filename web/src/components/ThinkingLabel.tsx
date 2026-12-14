import { useT } from "../i18n";
import type { ThinkingStatus } from "../types";

export const effortLabels = {
	off: "effortOff",
	minimal: "effortMinimal",
	low: "effortLow",
	medium: "effortMedium",
	high: "effortHigh",
	xhigh: "effortXhigh",
	max: "effortMax",
	persistent: "effortPersistent",
} as const;

export function ThinkingLabel({ status }: { status?: ThinkingStatus | null }) {
	const t = useT();
	if (!status) return null;
	const key = effortLabels[status.level as keyof typeof effortLabels];
	const level = key ? t(key) : status.level;
	const text =
		status.mode === "fixed"
			? t("thinkingFixed", { level: level ?? "" })
			: status.mode === "level"
				? level
				: t(status.mode === "auto" ? "thinkingAuto" : status.mode === "single" ? "thinkingSingle" : "thinkingAdaptive");
	return <span className="thinking-level-label">{text}</span>;
}
