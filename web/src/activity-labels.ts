import type { Translate } from "./i18n";

export function activityStatus(t: Translate, status: string) {
	switch (status) {
		case "running": case "started": return t("toolActiveLabel");
		case "pending": case "queued": return t("toolPendingLabel");
		case "complete": case "completed": return t("executionCompleted");
		case "failed": case "error": return t("toolFailedLabel");
		case "aborted": case "cancelled": case "dropped": return t("toolCancelledLabel");
		case "interrupted": return t("toolInterruptedLabel");
		case "active": return t("taskStepCurrent");
		default: return status;
	}
}

export function stepStatus(t: Translate, status: string) {
	return t(status === "completed" ? "done" : status === "abandoned" ? "taskCancelled" : status === "in_progress" ? "taskStepCurrent" : "todoPending");
}
