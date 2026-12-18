import { describe, expect, it } from "vitest";
import { appendNotice, isMissingWorkingDirectoryNotice } from "../../web/src/notices.js";
import type { Notice } from "../../web/src/notices.js";

const warning: Notice = { id: 1, level: "error", text: "目录不可读：ENOENT: scandir 'D:\\knowledge-base\\raw'", conversationId: "a" };

describe("notice aggregation", () => {
	it("shows repeated directory errors once, with their occurrence count", () => {
		let notices: Notice[] = [];
		for (let id = 1; id <= 4; id++) notices = appendNotice(notices, { ...warning, id });
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatchObject({ id: 1, count: 4, text: warning.text });
	});
	it("keeps different conversations, severities and texts separate", () => {
		let notices = [warning];
		for (const incoming of [{ ...warning, id: 2, conversationId: "b" }, { ...warning, id: 3, level: "info" as const }, { ...warning, id: 4, text: "another error" }, { ...warning, id: 5, conversationId: undefined }]) notices = appendNotice(notices, incoming);
		expect(notices).toHaveLength(5);
	});
	it("merges non-adjacent repeats immutably and preserves other notices", () => {
		const other: Notice = { id: 2, level: "info", text: "saved" };
		const original = [warning, other];
		const merged = appendNotice(original, { ...warning, id: 3 });
		expect(merged).toHaveLength(2);
		expect(merged[0].count).toBe(2);
		expect(original[0].count).toBeUndefined();
		expect(merged[1]).toBe(other);
	});
	it("retains the six-notice limit and starts fresh after dismissal", () => {
		let notices: Notice[] = [];
		for (let id = 0; id < 8; id++) notices = appendNotice(notices, { ...warning, id, text: String(id) });
		expect(notices.map(n => n.id)).toEqual([2, 3, 4, 5, 6, 7]);
		expect(appendNotice([], warning)[0].count ?? 1).toBe(1);
	});
	it("evicts oldest info notices before dropping errors or warnings", () => {
		let notices: Notice[] = [
			{ id: 1, level: "error", text: "critical error" },
			{ id: 2, level: "info", text: "info 1" },
			{ id: 3, level: "warning", text: "warn 1" },
			{ id: 4, level: "info", text: "info 2" },
			{ id: 5, level: "info", text: "info 3" },
			{ id: 6, level: "info", text: "info 4" },
		];
		notices = appendNotice(notices, { id: 7, level: "error", text: "second error" });
		expect(notices).toHaveLength(6);
		expect(notices.map(n => n.id)).toEqual([1, 3, 4, 5, 6, 7]);
	});
});


describe("missing working directory notice", () => {
	it("matches only the directory-switch stat error and preserves other failures", () => {
		expect(isMissingWorkingDirectoryNotice("切换工作目录失败：ENOENT: no such file or directory, stat '/missing/project'")).toBe(true);
		expect(isMissingWorkingDirectoryNotice(String.raw`切换工作目录失败：ENOENT: no such file or directory, stat 'C:\missing\project'`)).toBe(true);
		for (const text of ["读取文件失败：ENOENT: no such file or directory, stat '/missing/file'", "切换工作目录失败：EACCES: permission denied, stat '/private'", "切换工作目录失败：ENOENT: no such file or directory, open '/missing/config'", "切换工作目录失败：路径不是目录"]) {
			expect(isMissingWorkingDirectoryNotice(text)).toBe(false);
		}
	});
});
