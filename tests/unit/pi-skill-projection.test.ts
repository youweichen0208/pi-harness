import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { projectMessageWithMap } from "../../server/pi/presentation.js";
import { ConversationIndex } from "../../server/pi/catalog.js";
import { officialDirectory } from "../../server/pi/session-file.js";

const expanded = (name: string, args?: string) => {
	const base = `/tmp/skills/${name}`;
	const block = `<skill name="${name}" location="${base}/SKILL.md">\nReferences are relative to ${base}.\n\n# ${name}\nFollow these steps.\n</skill>`;
	return args ? `${block}\n\n${args}` : block;
};

describe("Pi expanded skill block projection", () => {
	it("projects expanded /skill invocations back to the authored slash draft", () => {
		const withArgs = projectMessageWithMap({ role: "user", timestamp: 1, content: expanded("demo", "inspect auth") }, 0, "e1");
		expect(withArgs?.message.questionText).toBe("/skill:demo inspect auth");

		const bare = projectMessageWithMap({ role: "user", timestamp: 2, content: expanded("demo") }, 1, "e2");
		expect(bare?.message.questionText).toBe("/skill:demo");
	});

	it("preserves user attachments alongside an expanded skill invocation", () => {
		const content = `${expanded("demo", "review file")}\n\n<file path="src/a.ts">\n\`\`\`\nexport const x = 1;\n\`\`\`\n</file>`;
		const projected = projectMessageWithMap({ role: "user", timestamp: 3, content }, 0, "e3");
		expect(projected?.message.questionText).toBe("/skill:demo review file");
		expect(projected?.message.userAttachments?.map(a => a.path)).toEqual(["src/a.ts"]);
	});

	it("leaves user-authored literal <skill> XML visible", () => {
		const literal = '<skill name="example" location="demo">\nquoted text\n</skill>';
		const projected = projectMessageWithMap({ role: "user", timestamp: 4, content: literal }, 0, "e4");
		expect(projected?.message.questionText).toBeUndefined();
	});

	it("formats discovered official CLI session titles from expanded skill blocks", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-skill-catalog-"));
		const prevSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
		try {
			const cwd = join(root, "workspace");
			const sessionsDir = join(root, "sessions");
			mkdirSync(cwd, { recursive: true });
			mkdirSync(sessionsDir, { recursive: true });
			process.env.PI_CODING_AGENT_SESSION_DIR = sessionsDir;
			const sm = SessionManager.create(cwd, officialDirectory(cwd));
			sm.appendMessage({ role: "user", timestamp: Date.now(), content: expanded("deploy", "staging") });
			const idx = new ConversationIndex(join(root, "data"));
			try {
				const found = idx.discover("client-1", cwd);
				expect(found).toHaveLength(1);
				expect(found[0]?.title).toBe("/skill:deploy staging");
			} finally {
				idx.close();
			}
		} finally {
			if (prevSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
			else process.env.PI_CODING_AGENT_SESSION_DIR = prevSessionDir;
			rmSync(root, { recursive: true, force: true });
		}
	});
});
