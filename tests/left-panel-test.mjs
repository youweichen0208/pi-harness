import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("left-panel", async c => {
	const a = c.cwd, b = join(c.home, "second-project");
	await mkdir(b);
	await mkdir(c.data, { recursive: true });
	await writeFile(join(a, "a.txt"), "A");
	await writeFile(join(b, "b.txt"), "B");
	await writeFile(join(c.data, "project-workspaces.json"), JSON.stringify({
		revision: 1, workspaces: [{ id: "fixture", name: "Workspace", paths: [a, b] }],
	}));
	const wire = await c.start();
	const { page } = c.browser;
	const panel = page.locator(".panel-left");
	await panel.locator(".project-item.active").waitFor();
	const first = wire.id;
	const before = wire.events.length;
	await page.keyboard.press("ControlOrMeta+n");
	await wire.wait(() => wire.sent.some(m => m.type === "new_chat"), "new chat action");
	await wire.wait(() => wire.events.slice(before).some(m => m.type === "snapshot"), "blank refresh");
	assert.equal(wire.id, first);
	assert.equal(await panel.locator(".session-item").count(), 1);
	assert.equal(await panel.locator(".session-item.active").count(), 1);
	for (const [target, file, other] of [[b, "b.txt", "a.txt"], [a, "a.txt", "b.txt"]]) {
		await panel.locator(".project-item[title=" + JSON.stringify(target) + "]").click();
		await wire.wait(() => wire.state.cwd === target && wire.state.runtime.ready, "workspace switch");
		await page.locator(".workspace-files-toggle").click();
		await page.locator(".panel-right .file-name", { hasText: file }).waitFor();
		assert.equal(await page.locator(".panel-right .file-name", { hasText: other }).count(), 0);
		assert.equal(await panel.locator(".project-item.active").getAttribute("title"), target);
		assert.equal(wire.id === first, target === a);
		assert.equal(wire.messages.length, 0);
	}
	c.evidence.push("new blank reused, project list and files agree in both directions");
}, { browser: true, noRequests: true });
