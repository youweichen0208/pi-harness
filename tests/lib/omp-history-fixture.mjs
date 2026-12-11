// Seed the same OMP JSONL and owner index used by the production reopen path.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function historyFixture(root, owner, projects, activeCwd = projects[0].cwd) {
	const dataDir = join(root, "data"), home = join(root, "omp-home"), profile = join(home, ".omp", "agent");
	mkdirSync(profile, { recursive: true });
	writeFileSync(join(profile, "models.yml"), JSON.stringify({ providers: { fixture: { api: "openai-completions",
		baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-only", models: [{ id: "fixture", name: "Fixture" }] } } }));
	const chats = projects.map(({ cwd, messages }) => {
		const id = randomUUID(), created = Date.now(), timestamp = new Date(created).toISOString();
		const directory = join(dataDir, "omp", "conversations", id);
		mkdirSync(directory, { recursive: true });
		const file = join(directory, timestamp.replace(/[:.]/g, "-") + "_" + id + ".jsonl");
		let parentId = null;
		const entries = messages.map(message => {
			const entry = { type: "message", id: randomUUID(), parentId, timestamp, message };
			parentId = entry.id; return entry;
		});
		writeFileSync(file, [{ type: "session", version: 3, id, cwd, timestamp }, ...entries].map(e => JSON.stringify(e)).join("\n") + "\n");
		return { id, owner, cwd, file, count: messages.length, created, updated: created };
	});
	const clients = join(dataDir, "omp", "clients");
	mkdirSync(clients, { recursive: true });
	const hash = createHash("sha256").update(owner).digest("hex");
	writeFileSync(join(clients, hash + ".json"), JSON.stringify({ version: 1, active: chats.find(c => c.cwd === activeCwd)?.id, chats }));
	return { PI_WEB_DATA_DIR: dataDir, PI_WEB_OMP_HOME: home, PI_WEB_OMP_CACHE_DIR: process.env.PI_WEB_OMP_CACHE_DIR || join(tmpdir(), "pi-harness-test-omp") };
}
