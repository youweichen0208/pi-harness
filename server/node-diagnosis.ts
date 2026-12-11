const stepLimit = 4;
export const checkpoint = "SSH diagnosis checkpoint. Stop tool use and answer the user now: give the best-supported conclusion and its scope, the single observation that could overturn it, and the smallest missing input (or say none). Wait for the user's response.";
export const nodeDiagnosisInstructions = `During diagnosis, supply the same diagnosticGoal on all tool calls testing the same hypothesis, including another path, host or tool. Omit it for ordinary independent work. Stop as soon as the evidence supports an answer. At ${stepLimit} steps on one subgoal, or two consecutive tool failures, give a checkpoint: current defensible conclusion, one fact that could overturn it, and what input is missing. Wait for that input before branching.
A successful search with no matches is negative evidence within the searched source and time range. Check at most one other relevant location for the same hypothesis. Distinguish unavailable logs and failed searches from an actual absence of matches. If a redacted request body or request ID from the user is the cheapest discriminating input, ask for it immediately.
When a toolchain is missing or repeatedly fails, state the gap and an existing alternative (for example, inspect the source repository or ask for existing tool output). Do not implement a replacement parser or build a new toolchain to prolong diagnosis.`;

export class NodeDiagnosis {
	private previousGoal = "";
	private steps = 0;
	private errors = 0;
	private misses = new Map<string, number>();
	suspended = false;

	record(tool: string, args: Record<string, unknown>, output: string, failed: boolean) {
		const goal = typeof args.diagnosticGoal === "string" ? args.diagnosticGoal.trim() : "";
		this.steps = goal ? (goal === this.previousGoal ? this.steps : 0) + 1 : 0;
		this.previousGoal = goal;
		const cmd = args.command;
		const grep = tool === "remote_command" && typeof cmd === "string" && /^\s*(?:\/(?:usr\/)?bin\/)?grep\s/.test(cmd) && !/[;&|\n`$<>]/.test(cmd);
		const miss = failed && grep && /^SSH command exit: 1(?:\n|$)/.test(output);
		const negatives = miss && goal ? (this.misses.get(goal) ?? 0) + 1 : 0;
		if (negatives) this.misses.set(goal, negatives);
		this.errors = failed && !miss ? this.errors + 1 : 0;
		this.suspended ||= this.steps >= stepLimit || this.errors >= 2 || negatives >= 2;
		return this.suspended;
	}
}
