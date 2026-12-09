import { describe, expect, it } from "vitest";
import { bashPromptGuidelines } from "../../server/background-bash.js";

describe("bash prompt guidelines", () => {
	it("keeps the native rules and adds probe batching for a local shell", () => {
		const guidelines = bashPromptGuidelines({ promptGuidelines: ["Native rule"] }, false, "darwin");
		expect(guidelines[0]).toBe("Native rule");
		expect(guidelines.join(" ")).toMatch(/Batch independent probes: when several probes read the same file/);
		expect(guidelines.join(" ")).toMatch(/gh run watch/);
		expect(guidelines.join(" ")).not.toMatch(/Git Bash\/MSYS/);
	});

	it("adds MSYS path and reserved-name guidance only on Windows", () => {
		const guidelines = bashPromptGuidelines(undefined, false, "win32").join(" ");
		expect(guidelines).toMatch(/Git Bash\/MSYS/);
		expect(guidelines).toMatch(/cygpath -w/);
		expect(guidelines).toMatch(/reserved device names \(NUL, CON, AUX, PRN, COM1-9, LPT1-9\)/);
		expect(guidelines).toContain("\\\\?\\");
	});

	it("keeps local-shell and Windows guidance out of the remote tool", () => {
		const guidelines = bashPromptGuidelines({ promptGuidelines: ["Native rule"] }, true, "win32").join(" ");
		expect(guidelines).not.toMatch(/Native rule|Batch independent probes|Git Bash\/MSYS|reserved device names/);
		expect(guidelines).toMatch(/gh run watch/);
	});
});
