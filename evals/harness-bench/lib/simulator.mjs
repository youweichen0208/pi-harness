// The same deterministic policy runs on the host for both adapters. No verifier input.
export const answer = "请根据需求自行判断并继续，不需要再向我确认。全部完成后单独一行输出 DONE。";
export const continuation = "如果还有未完成的需求，请继续；如果已经全部完成并验证过，请单独一行输出 DONE。";
export const instruction = "全部完成后单独一行输出 DONE。";
export const finalLine = text => String(text).trim().split(/\r?\n/).at(-1)?.trim() ?? "";
const done = /^\s*([\x60*_]{0,2})DONE(?:[.。]?\1|\1[.。]?)\s*$/;
export class Simulator {
	used = 0;
	ask() {
		if (this.used >= 4) return { end: "interaction-limit", abort: true };
		this.used++;
		return { kind: "ask", text: answer };
	}
	settle(text, tools) {
		const line = finalLine(text);
		if (done.test(line)) return { end: "done" };
		if (this.used >= 4) return { end: "interaction-limit" };
		this.used++;
		return !tools && /[?？]$/.test(line)
			? { kind: "question", text: answer }
			: { kind: "continue", text: continuation };
	}
}

export function checkBudget(relay) {
	if (relay.refusal) throw Error(relay.refusal.message);
	if (relay.clock.expired) throw Error("Agent timeout");
	if (relay.exhausted) throw Error("Request budget exhausted");
	if (relay.paused) throw Error("Evaluation paused");
}
export const messageText = msg => (msg?.content ?? []).filter(part => part.type === "text").map(p => p.text).join("\n");
