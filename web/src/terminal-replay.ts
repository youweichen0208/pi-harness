// zsh PROMPT_SP writes a reverse-video marker, pads to the old right edge,
// then erases it with CR, space, CR. Only at column zero is the padding a
// no-op. Replaying it in a narrower grid would wrap before the erase.
const ZSH_EMPTY_LINE_PADDING = /((?:^|\r\n)\x1b\[1m\x1b\[7m[%#]\x1b\[27m\x1b\[1m\x1b\[0m) +(?=\r \r)/g;

/** Only for complete snapshots. A live chunk can start mid-line. */
export function normalizeTerminalReplay(data: string): string {
	return data.replace(ZSH_EMPTY_LINE_PADDING, "$1");
}
