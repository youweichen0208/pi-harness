import { useId, type ReactNode } from "react";
import { FiCheckSquare, FiChevronRight, FiLayers, FiUsers } from "react-icons/fi";
import type { ActivitySection } from "../activity-links";
import { useT } from "../i18n";

export const activitySections = {
	todos: { title: "ompTodos", icon: FiCheckSquare },
	agents: { title: "activityAgents", icon: FiUsers },
	jobs: { title: "overviewJobs", icon: FiLayers },
} as const;

export interface ActivityGroups {
	expanded: Partial<Record<ActivitySection, boolean>>;
	setOpen: (section: ActivitySection, open: boolean) => void;
	full: Partial<Record<ActivitySection, boolean>>;
	setFull: (section: ActivitySection, full: boolean) => void;
}

// Keep the three sections reachable together in a short sidebar. Explicit
// links to items open the full list before the parent scrolls to its target.
const previewCount = 4;
export function activityPreview<T>(entries: T[], full?: boolean, current: number | ((entry: T) => boolean) = 0) {
	if (full || entries.length <= previewCount + 1) return entries;
	if (typeof current === "function") {
		// A late-starting worker can be well past the first page. Reserve
		// space for active rows without changing their order on expansion.
		const active = new Set(entries.filter(current).slice(0, previewCount));
		let remaining = previewCount - active.size;
		return entries.filter(entry => active.has(entry) || remaining-- > 0);
	}
	const start = Math.max(0, Math.min(entries.length - previewCount, current - 1));
	return entries.slice(start, start + previewCount);
}

interface GroupProps {
	name: keyof typeof activitySections;
	groups: ActivityGroups;
	meta?: ReactNode;
	count: number;
	children: ReactNode;
}

export function ActivityGroup({ name, groups, count, meta, children }: GroupProps) {
	const t = useT(), id = useId();
	const { title, icon: Icon } = activitySections[name];
	const open = groups.expanded[name] !== false;
	return <section className="omp-activity-section" data-section={name} tabIndex={-1} aria-labelledby={id}>
		<h3>
			<button type="button" aria-expanded={open} aria-controls={id + "-body"} onClick={() => groups.setOpen(name, !open)}>
				<Icon aria-hidden="true" />
				<span id={id}>{t(title)}</span>
				{meta && <small>{meta}</small>}
				<FiChevronRight className="activity-chevron" aria-hidden="true" />
			</button>
		</h3>
		{/* Keep in-progress edits and open transcripts intact while browsing other sections. */}
		<div className="activity-body" id={id + "-body"} hidden={!open}>
			{children}
			{count > previewCount + 1 && <button type="button" className="activity-all" aria-expanded={!!groups.full[name]}
				onClick={() => groups.setFull(name, !groups.full[name])}>
				{groups.full[name] ? t("overviewLess") : t("overviewAll") + " (" + count + ")"}
			</button>}
		</div>
	</section>;
}
