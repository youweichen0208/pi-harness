import { describe, expect, it } from "vitest";
import { activityEvent, applyActivity, initialActivity, nativeUsageLimit } from "../../server/omp/activity.js";

describe("OMP activity projection", () => {
	it("tracks cache warming, retry fallback, goal mode, advisor catchup, ttsr rules, and todo auto-clear", () => {
		const a = initialActivity();
		applyActivity(a, {
			hasPendingAsyncWork: true,
			isCompacting: false,
			todoPhases: [{ name: "Phase 1", tasks: [{ content: "Audit", status: "in_progress" }] }],
			goal: { enabled: true, mode: "active", goal: { objective: "Ship fix", status: "active", tokensUsed: 1200, tokenBudget: 50000 } },
		});
		expect(a.pending).toBe(true);
		expect(a.todos).toEqual([{ phase: "Phase 1", text: "Audit", status: "in_progress" }]);
		expect(a.goal).toEqual({ objective: "Ship fix", status: "active", tokensUsed: 1200, tokenBudget: 50000 });

		activityEvent(a, "cache_warming_start", {});
		expect(a.warming).toBe(true);
		activityEvent(a, "cache_warming_end", {});
		expect(a.warming).toBe(false);

		activityEvent(a, "retry_fallback_applied", { from: "a/m1", to: "b/m2" });
		expect(a.fallback).toBe("a/m1 → b/m2");
		activityEvent(a, "retry_fallback_succeeded", { model: "b/m2" });
		expect(a.fallback).toBe("b/m2");

		activityEvent(a, "advisor_catchup_start", { advisors: ["security", "perf"] });
		expect(a.advisorWaiting).toEqual(["security", "perf"]);
		activityEvent(a, "advisor_catchup_end", {});
		expect(a.advisorWaiting).toEqual([]);

		activityEvent(a, "ttsr_triggered", { rules: [{ name: "no-secret-echo", path: "rules/sec.md" }] });
		expect(a.ttsrRules).toEqual(["no-secret-echo"]);

		activityEvent(a, "todo_auto_clear", {});
		expect(a.todos).toEqual([]);

		activityEvent(a, "goal_updated", { goal: null });
		expect(a.goal).toBeNull();

		activityEvent(a, "auto_retry_start", {});
		expect(a.retrying).toBe(true);
		activityEvent(a, "advisor_catchup_start", { advisors: [] });
		expect(a.advisorWaiting).toEqual(["advisor"]);
		activityEvent(a, "session_settled", {});
		expect(a.pending).toBe(false);
		expect(a.retrying).toBe(false);
		expect(a.advisorWaiting).toEqual([]);
	});

	it("parses OMP low_priority and wrap_up usageLimit states", () => {
		expect(nativeUsageLimit({ stage: "low_priority", resetsAtSec: 1700000000, allowanceLeftPercent: 42.4 })).toEqual({
			stage: "low_priority",
			resetsAtSec: 1700000000,
			allowanceLeftPercent: 42,
		});
		expect(nativeUsageLimit({ stage: "wrap_up", extraUsage: true, resetsAtSec: 1700003600 })).toEqual({
			stage: "wrap_up",
			extraUsage: true,
			resetsAtSec: 1700003600,
		});
		expect(nativeUsageLimit(null)).toBeNull();
	});
});
