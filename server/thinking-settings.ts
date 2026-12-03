import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./private-file.js";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingMode = "auto" | ModelThinkingLevel;
const modes = new Map<string, ThinkingMode>();
function valid(value: unknown): value is ThinkingMode {
	return value === "auto" || thinkingLevels.some((level) => level === value);
}
export function thinkingMode(dataDir?: string): ThinkingMode {
	if (!dataDir) return "auto";
	if (!modes.has(dataDir)) {
		let mode: unknown;
		try {
			mode = JSON.parse(readFileSync(join(dataDir, "thinking.json"), "utf8")).mode;
		} catch {
			/* Optional preference. */
		}
		modes.set(dataDir, valid(mode) ? mode : "auto");
	}
	return modes.get(dataDir)!;
}
export function setThinkingMode(dataDir: string, mode: unknown) {
	if (!valid(mode)) throw new Error("Invalid thinking mode");
	writeFileAtomic(join(dataDir, "thinking.json"), JSON.stringify({ mode }));
	modes.set(dataDir, mode);
}
