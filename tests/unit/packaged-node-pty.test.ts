import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { patchWindowsPtyFiles } from "../../server/patch-windows-pty.js";

it("prepares all pinned ConPTY helpers before signing and refuses unknown builds", () => {
	const source = dirname(createRequire(import.meta.url).resolve("node-pty"));
	const temp = mkdtempSync(join(tmpdir(), "pi-windows-pty-"));
	try {
		const lib = join(temp, "lib");
		mkdirSync(lib);
		const files = ["windowsConoutConnection.js", "windowsPtyAgent.js", "conpty_console_list_agent.js"];
		for (const name of files) copyFileSync(join(source, name), join(lib, name));
		patchWindowsPtyFiles(temp);
		const inspect = () => files.map(name => {
			const file = join(lib, name);
			const text = readFileSync(file, "utf8");
			expect(text.match(/pi-harness:/g)).toHaveLength(1);
			return [text, statSync(file, { bigint: true }).mtimeNs];
		});
		const before = inspect();
		patchWindowsPtyFiles(temp);
		expect(inspect()).toEqual(before);
		const helper = join(lib, files[2]);
		writeFileSync(helper, "unexpected source");
		expect(() => patchWindowsPtyFiles(temp)).toThrow(/conpty_console_list_agent/);
		expect(readFileSync(helper, "utf8")).toBe("unexpected source");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});
