import { appendFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** Copied into an isolated dist tree for benchmark builds only. */
export function createBuildProfile(arm, dir, childIsolation) {
	if (!/^(C(\+Ask|\+Todo)?|H[01]{3})$/.test(arm) || !isAbsolute(dir)) throw Error("Invalid benchmark profile");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const add = (name, data) => appendFileSync(join(dir, name), JSON.stringify(data) + "\n", { mode: 0o600 });
	const event = data => add("events.jsonl", { ...data, at: Date.now() });
	const h = arm.startsWith("H");
	return Object.freeze({
		inheritChildModel: true, childIsolation,
		plan: h && arm[1] === "1", subagents: h && arm[2] === "1", background: h && arm[3] === "1",
		ask: h || arm === "C+Ask", todo: h || arm === "C+Todo",
		finalized(record, sessionId) { add(sessionId + ".jsonl", record); },
		dropped(count) { event({ type: "dropped", count }); },
		bound(s) {
			event({ type: "bound", sessionId: s.sessionId, tools: s.getAllTools().map(t => t.name),
				contextFiles: s.resourceLoader.getAgentsFiles().agentsFiles.length, skills: s.resourceLoader.getSkills().skills.length });
		},
		turnEnd(sessionId) { event({ type: "turn_end", sessionId }); },
	});
}
