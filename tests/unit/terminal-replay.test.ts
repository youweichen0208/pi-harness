import { expect, test } from "vitest";
import { normalizeTerminalReplay } from "../../web/src/terminal-replay.js";

const marker = "\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m";
const erase = "\r \r";
const prompt = "\r\x1b[0m\x1b[27m\x1b[24m\x1b[Jproject % ";

test("a replay drops only the old padding on an empty zsh prompt line", () => {
	const previous = marker + " ".repeat(79) + erase + prompt;
	const current = marker + " ".repeat(41) + erase + prompt;
	const clean = marker + erase + prompt;
	expect(normalizeTerminalReplay(previous + "echo ok\r\nok\r\n" + current))
		.toBe(clean + "echo ok\r\nok\r\n" + clean);
});

test("preserves a real partial line, percent output, reverse video and incomplete sequences", () => {
	const padding = " ".repeat(79);
	for (const data of [
		"sample" + marker + padding + erase + prompt,
		"100%\r\n%\r\n" + prompt,
		"\x1b[7m%\x1b[0m" + padding + erase,
		marker + padding + "\r",
		"\x1b[1;100H" + marker + padding + erase,
	]) expect(normalizeTerminalReplay(data)).toBe(data);
});
