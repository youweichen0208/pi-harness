import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("conv-cwd", async c => {
	const other = join(c.home, "separate-project");
	await mkdir(other);
	const wire = await c.start();
	const initial = wire.id;
	const blank = await wire.request({ type: "new_chat" }, m => m.type === "snapshot");
	assert.equal(blank.state.conversationId, initial);
	const a = wire.state.cwd, workspace = wire.state.workspaceId;
	const b = await wire.selectWorkspace(other), otherId = wire.id;
	assert.notEqual(a, b);
	assert.notEqual(wire.state.workspaceId, workspace);
	assert.notEqual(otherId, initial);
	for (const [path, id] of [[a, initial], [b, otherId]]) {
		const before = wire.events.length;
		await wire.selectWorkspace(path);
		assert.equal(wire.id, id);
		const list = await wire.wait(() => wire.events.slice(before).find(m => m.type === "conversations" && m.activeId === id), "project conversations");
		assert.equal(list.conversations.length, 1);
		assert(list.conversations.every(item => item.cwd === path));
		assert.equal(wire.state.cwdEvents.length, 0);
		assert.equal(wire.messages.length, 0);
	}
	assert(!wire.events.some(m => m.type === "notice" && m.text.includes("已切换到工作目录")));
	c.evidence.push("workspace identity, blank reuse, scoped lists and UI navigation without chat messages");
}, { noRequests: true });
