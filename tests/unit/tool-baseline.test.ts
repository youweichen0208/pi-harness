import { describe, expect, it } from "vitest";
import { planTools } from "../../server/pi/extensions/plan-state.js";
import { childTools, readOnlyChildTools } from "../../server/pi/extensions/subagents.js";
import { PlanExtension } from "../../server/pi/extensions/plan.js";
import { Tasks } from "../../server/pi/extensions/tasks.js";
import { Subagents } from "../../server/pi/extensions/subagents.js";

/**
 * Locks built-in tool allowlists and schema-size baselines per entry mode so
 * Request Monitor leak rules and HIGH_TOOL_SCHEMA_TAX thresholds stay calibrated
 * to the real harness without causing alert fatigue on default sessions.
 */
describe("built-in tool allowlists and schema baselines", () => {
	function collectExtensionTools(factory: (api: any) => void) {
		const tools: Array<{ name: string; schemaChars: number }> = [];
		const api = {
			on() {},
			registerCommand() {},
			registerTool(def: { name: string; description?: string; parameters?: unknown }) {
				tools.push({
					name: def.name,
					schemaChars: JSON.stringify({ name: def.name, description: def.description ?? "", parameters: def.parameters ?? {} }).length,
				});
			},
			appendEntry() {},
			getActiveTools: () => [],
			setActiveTools() {},
			getAllTools: () => [],
		};
		factory(api);
		return tools;
	}

	it("keeps planTools strictly read-only plus submit_plan and ask", () => {
		expect([...planTools]).toEqual(["read", "grep", "find", "ls", "submit_plan", "ask"]);
		for (const forbidden of ["write", "edit", "bash", "powershell", "codemode", "task", "bash_task", "remote_exec", "embedded_browser"]) {
			expect(planTools).not.toContain(forbidden);
		}
	});

	it("keeps subagent allowlists isolated from orchestration and host side-effect tools", () => {
		expect([...readOnlyChildTools]).toEqual(["read", "grep", "find", "ls"]);
		expect([...childTools]).toEqual(["read", "grep", "find", "ls", "bash", "write", "edit"]);
		for (const forbidden of ["task", "ask", "submit_plan", "request_plan_mode", "bash_task", "remote_exec", "embedded_browser"]) {
			expect(childTools).not.toContain(forbidden);
		}
	});

	it("locks built-in harness extension tool counts and schema bytes below HIGH_TOOL_SCHEMA_TAX thresholds", () => {
		const plan = new PlanExtension("rt-baseline", () => {});
		const tasks = new Tasks({ dataDir: "/tmp", host: async () => ({}) }, () => {}, () => true);
		const subagents = new Subagents({ dataDir: "/tmp", agentDir: "/tmp", modelRuntime: {} as any, changed: () => {}, canLaunch: () => true });

		const planRegistered = collectExtensionTools(plan.factory);
		const taskRegistered = collectExtensionTools(tasks.factory);
		const subagentRegistered = collectExtensionTools(subagents.factory);

		expect(planRegistered.map(t => t.name).sort()).toEqual(["ask", "request_plan_mode", "submit_plan"]);
		expect(taskRegistered.map(t => t.name).sort()).toEqual(["bash_task", "task_cancel", "task_output", "task_status", "task_wait", "todo"]);
		expect(subagentRegistered.map(t => t.name)).toEqual(["task"]);

		// Built-in extension tools (10 registered; submit_plan is inactive in normal mode -> 9 active + 4 core SDK tools = 13 normal baseline)
		const totalExtTools = planRegistered.length + taskRegistered.length + subagentRegistered.length;
		const totalExtSchemaChars = [...planRegistered, ...taskRegistered, ...subagentRegistered].reduce((sum, t) => sum + t.schemaChars, 0);
		expect(totalExtTools).toBe(10);
		// Keep default extension schema compact (< 8 KB across all 10 built-in extension tools; total with SDK core < 12 KB, well under 32 KB tax threshold)
		expect(totalExtSchemaChars).toBeLessThan(8_000);
	});
});
