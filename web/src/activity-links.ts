export type ActivitySection = "session";
export interface ActivityTarget {
	conversationId: string;
	section?: ActivitySection;
}
export function openActivity(conversationId: string, section: ActivitySection) {
	window.dispatchEvent(new CustomEvent<ActivityTarget>("pi_activity_open", { detail: { conversationId, section } }));
}
