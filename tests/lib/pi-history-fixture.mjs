// Seed history using the public Pi serializer and the same index as the server.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ConversationIndex } from "../../dist/server/pi/catalog.js";
import { profileEnv } from "./pi-profile.mjs";

export function historyFixture(root, owner, projects, activeCwd = projects[0].cwd) {
	return seedHistory(root, owner, projects, activeCwd).env;
}

export function seedHistory(root, owner, projects, activeCwd = projects[0].cwd) {
	const env = { ...profileEnv(join(root, "data")), PI_WEB_CWD: activeCwd };
	const dir = env.PI_CODING_AGENT_SESSION_DIR = join(env.PI_CODING_AGENT_DIR, "sessions");
	const index = new ConversationIndex(join(env.PI_WEB_DATA_DIR, "pi"));
	const seen = new Set();
	try {
		const chats = projects.map(({ cwd, messages, title }) => {
			const id = randomUUID(), created = Date.now();
			const session = SessionManager.create(cwd, dir, { id });
			for (const message of messages) session.appendMessage(message);
			if (title) session.appendSessionInfo(title);
			const item = { id, owner, cwd, file: messages.length || title ? session.getSessionFile() : undefined, title, count: messages.length, created, updated: created };
			// Each seeded workspace has already been visited. Its first listed
			// history is the user’s previous selection in that workspace.
			index.save(item, !seen.has(cwd));
			seen.add(cwd);
			return item;
		});
		return { env, chats };
	} finally { index.close(); }
}
