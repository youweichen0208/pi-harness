import { useId, type ReactNode } from "react";
import { FiCheckSquare, FiChevronRight, FiLayers, FiMessageCircle, FiSliders, FiTarget, FiUsers } from "react-icons/fi";
import type { ActivitySection } from "../activity-links";
import { useT } from "../i18n";

export const activitySections = {
	todos: { title: "ompTodos", icon: FiCheckSquare },
	goal: { title: "ompGoal", icon: FiTarget },
	agents: { title: "activityAgents", icon: FiUsers },
	questions: { title: "ompSideQuestion", icon: FiMessageCircle },
	jobs: { title: "activityJobs", icon: FiLayers },
	session: { title: "activitySession", icon: FiSliders },
} as const;

export interface ActivityGroups {
	expanded: Partial<Record<ActivitySection, boolean>>;
	setOpen: (section: ActivitySection, open: boolean) => void;
}

interface GroupProps {
	name: ActivitySection;
	groups: ActivityGroups;
	defaultOpen?: boolean;
	meta?: ReactNode;
	children: ReactNode;
}

export function ActivityGroup({ name, groups, defaultOpen = false, meta, children }: GroupProps) {
	const t = useT(), id = useId();
	const { title, icon: Icon } = activitySections[name];
	const open = groups.expanded[name] ?? defaultOpen;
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
		<div className="activity-body" id={id + "-body"} hidden={!open}>{children}</div>
	</section>;
}
