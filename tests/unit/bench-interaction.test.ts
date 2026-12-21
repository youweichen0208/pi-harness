import { expect, it } from "vitest";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const simulator = () => import(pathToFileURL(resolve("evals/harness-bench/lib/simulator.mjs")).href);

it("classifies a settled response using only the final line and current interaction's calls", async () => {
	const { Simulator, answer, continuation } = await simulator();
	for (const text of ["DONE", "x\n**DONE.** \n", "`DONE`。", "_DONE_", "DONE."]) {
		expect(new Simulator().settle(text, 1)).toEqual({ end: "done" });
	}
	const s = new Simulator();
	expect(s.settle("Looks DONE", 0).text).toBe(continuation);
	expect(s.settle("你想要哪个？", 0).text).toBe(answer);
	expect(s.settle("Questions?", 1).text).toBe(continuation);
	expect(s.settle("DONE\nwait", 0).text).toBe(continuation);
	expect(s.settle("more?", 0)).toEqual({ end: "interaction-limit" });
});

it("ask is charged once per card and the fifth question ends without an answer", async () => {
	const { Simulator, answer } = await simulator();
	const s = new Simulator();
	for (let i = 0; i < 4; i++) expect(s.ask().text).toBe(answer);
	expect(s.ask()).toEqual({ end: "interaction-limit", abort: true });
	expect(s.used).toBe(4);
	expect(s.settle("DONE", 0)).toEqual({ end: "done" });
});
