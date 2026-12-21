export function checkpoints({ timeLimit, tokenLimit, read, save }) {
	const rows = [], taken = new Set();
	function boundary(type) {
		if (type !== "turn_end" && type !== "agent_settled") return;
		const at = read();
		let snapshot;
		for (const [unit, value, limit] of [["time", at.agentMs, timeLimit], ["tokens", at.tokens, tokenLimit]]) {
			if (!(limit > 0)) continue;
			for (const percent of [25, 50, 75, 100]) {
				const name = unit + "-" + percent;
				if (taken.has(name) || value * 100 < limit * percent) continue;
				snapshot ??= save();
				rows.push({ name, snapshot, ...at, limit, type });
				taken.add(name);
			}
		}
	}
	return { rows, boundary };
}
