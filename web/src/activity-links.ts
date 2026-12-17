export type ActivitySection = "todos" | "agents" | "jobs" | "questions" | "goal" | "session";
export interface ActivityTarget {
	conversationId: string;
	section?: ActivitySection;
	agentId?: string;
	jobId?: string;
	/** A newly published task list can be shown without a focus jump or refresh. */
	revealOnly?: boolean;
}
export function openActivity(conversationId: string, section: ActivitySection, target?: Pick<ActivityTarget, "agentId" | "jobId">) {
	window.dispatchEvent(new CustomEvent<ActivityTarget>("omp_activity_open", { detail: { conversationId, section, ...target } }));
}
