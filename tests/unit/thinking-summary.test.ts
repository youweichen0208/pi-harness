import { describe, expect, it } from "vitest";
import { readableThinkingSummary } from "../../web/src/thinking-summary.js";

describe("readableThinkingSummary", () => {
	it("uses the latest readable line and removes list decoration", () => {
		expect(readableThinkingSummary("先核对现状。\n- 已完成消息快照分析，检查状态同步机制。\n")).toBe("已完成消息快照分析，检查状态同步机制。");
	});

	it("keeps readable English sentences", () => {
		expect(readableThinkingSummary("Check the current state")).toBe("Check the current state");
	});

	it("omits commands, paths, data and code", () => {
		for (const thinking of ["npm run build", "server/thinking-timing.ts", '{"status":"running"}', "const elapsed = 6;", "tool_execution_end"]) {
			expect(readableThinkingSummary(thinking)).toBeNull();
		}
	});

	it("keeps the latest readable summary across partial tokens and technical lines", () => {
		let thinking = "已完成策略分析。";
		for (const chunk of ["\nWait", "\nrg -n timing server", "\n", "{\"state\":\"checking\"}", "\nNext"]) {
			thinking += chunk;
			expect(readableThinkingSummary(thinking)).toBe("已完成策略分析。");
		}
		expect(readableThinkingSummary(thinking + " I will verify the result.")).toBe("Next I will verify the result.");
	});

	it("does not retain a summary from a different thinking block", () => {
		expect(readableThinkingSummary("Checking the previous response.")).toBeTruthy();
		expect(readableThinkingSummary("npm run build\nconst elapsed = 6;\nWait")).toBeNull();
	});
});
