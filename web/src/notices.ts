export interface Notice {
	count?: number;
	conversationId?: string;
	id: number;
	level: "info" | "warning" | "error";
	text: string;
}

export function appendNotice(notices: Notice[], incoming: Notice): Notice[] {
	const existing = notices.findIndex(notice => notice.conversationId === incoming.conversationId
		&& notice.level === incoming.level && notice.text === incoming.text);
	if (existing >= 0) return notices.map((notice, index) => index === existing
		? { ...notice, count: (notice.count ?? 1) + 1 }
		: notice);
	const next = [...notices, incoming];
	if (next.length <= 6) return next;
	if (incoming.level !== "info") {
		const evict = next.findIndex(notice => notice.level === "info");
		if (evict >= 0) return next.filter((_, index) => index !== evict);
	}
	return next.slice(-6);
}

/** Legacy server notice envelope: only missing-directory stat failures. */
export function isMissingWorkingDirectoryNotice(text: string): boolean {
	return /^切换工作目录失败：ENOENT: no such file or directory, stat ['"]/u.test(text);
}
