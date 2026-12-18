import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Only a child running in the expected directory can print the full marker.
// The input echo and run_command banner never contain the PTY_OK prefix.
export function installPtyProbe(directory, executionLog) {
	const cwd = realpathSync.native(directory);
	writeFileSync(join(directory, "pty-probe.cjs"), `
if (require("node:fs").realpathSync.native(".") !== ${JSON.stringify(cwd)}) throw Error("Unexpected terminal cwd " + process.cwd());
const log = ${JSON.stringify(executionLog ?? null)};
if (log) require("node:fs").appendFileSync(log, process.argv[2] + "\\n");
console.log("PTY_OK:" + process.argv[2]);
`, { flag: "wx" });
}

export const probeCommand = marker => `node pty-probe.cjs ${marker}`;
export const probeOutput = marker => "PTY_OK:" + marker;
