import { describe, expect, it } from "vitest";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { approvalPrompt, planRequests, type PlanDraft } from "../../server/pi/extensions/plan-state.js";

let n = 0;
const base = () => ({ id: String(++n), parentId: null, timestamp: "" });
const user = (content: unknown) => ({ ...base(), type: "message", message: { role: "user", content, timestamp: 0 } });
const assistant = (stopReason: string) => ({ ...base(), type: "message", message: { role: "assistant", content: [], stopReason } });
const plan = (mode: string) => ({ ...base(), type: "custom", customType: "harness:plan", data: { mode } });
const branch = (...entries: unknown[]) => entries as SessionEntry[];
const draft: PlanDraft = { id: "p", revision: 1, title: "Plan", text: "# Plan\nDo it.", comments: [] };

describe("planRequests", () => {
	it("keeps every request since the conversation entered plan mode, without host refine prompts", () => {
		const entries = branch(user("old task"), assistant("stop"), plan("planning"), user("Build add(date, amount)"),
			assistant("stop"), plan("review"), user("Revise the following plan and submit it again.\n\n# Plan"), plan("planning"),
			user([{ type: "text", text: "Also keep ERR_LOCKED" }, { type: "image", data: "", mimeType: "image/png" }]), plan("review"));
		expect(planRequests(entries)).toEqual(["Build add(date, amount)", "Also keep ERR_LOCKED"]);
	});

	it("includes the request whose turn proposed plan mode", () => {
		const entries = branch(user("earlier"), assistant("stop"), user("Refactor the ledger"), assistant("toolUse"), plan("planning"), plan("review"));
		expect(planRequests(entries)).toEqual(["Refactor the ledger"]);
	});

	it("starts again after a plan is approved", () => {
		const entries = branch(plan("planning"), user("first"), plan("approved"), user("second"), assistant("stop"), plan("planning"), user("third"));
		expect(planRequests(entries)).toEqual(["third"]);
	});

	it("appends requests for fresh and compacted execution but not when the context is kept", () => {
		const entries = branch(plan("planning"), user("Use openAccount(id)"), plan("review"));
		expect(approvalPrompt(draft, "execute", entries)).toContain("<request>\nUse openAccount(id)\n</request>");
		expect(approvalPrompt(draft, "compact", entries)).toContain("openAccount(id)");
		expect(approvalPrompt(draft, "keep", entries)).toBe("Implement the approved plan below.\n\n# Plan\nDo it.");
	});
});
