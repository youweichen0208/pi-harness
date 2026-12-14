export type ActivitySection = "todos" | "agents" | "jobs" | "questions" | "goal" | "session";
export interface ActivityTarget {
	conversationId: string;
	section?: ActivitySection;
	agentId?: string;
	jobId?: string;
}
export function openActivity(conversationId: string, section: ActivitySection, target?: Pick<ActivityTarget, "agentId" | "jobId">) {
	window.dispatchEvent(new CustomEvent<ActivityTarget>("omp_activity_open", { detail: { conversationId, section, ...target } }));
}
