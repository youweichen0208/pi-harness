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
} as const;

export function ThinkingLabel({ status }: { status?: ThinkingStatus | null }) {
	const t = useT();
	if (!status) return null;
	const key = effortLabels[status.level as keyof typeof effortLabels];
	const text = key ? t(key) : status.level;
	return <span className="thinking-level-label">{text}</span>;
}
