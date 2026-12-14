// Historical evidence can still be displayed. Exercise FilesService with a
// scoped resolver here. Ordinary OMP chats have no resolver or Ask/Learn host.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FilesService } from "../dist/server/files-service.js";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser([["web", 1440, "en"]], async ({ page, base, sent, emit, respond, snapshot }) => {
	const { cwd: repoA, conversationId } = base;
	const filename = "knowledge-browser.ts", targetLine = 6000;
	const sources = new Map();
	async function source(name, path, char, text, startLine, endLine) {
		const id = "ev_" + char.repeat(32);
		const root = join(repoA, name);
		await mkdir(root);
		await writeFile(join(root, path), text);
		const evidence = {
			id, requestId: "historical", requestCwd: repoA, conversationId, path, startLine, endLine,
			scopeSourceIds: [name], source: { id: name, name, root, kind: name === "library" ? "knowledge" : "project" },
			fingerprint: createHash("sha256").update(text).digest("hex"), workingTree: "unknown",
		};
		sources.set(id, { evidence, root });
		return id;
	}
	const producerId = await source("repo-a", filename, "a", 'events.emit("volume.expanded")', 1, 1);
	const deepId = await source("repo-b", filename, "b", Array.from({ length: 6200 }, (_, index) =>
		index + 1 === targetLine ? "tasks.complete(id)" : "// line " + (index + 1)).join("\n"), targetLine - 1, targetLine + 1);
	const wikiId = await source("library", "history.md", "c", "# Historical note", 1, 1);
	let revoked = false, late = false;
	const delayed = Promise.withResolvers();
	const service = new FilesService({
		getCwd: () => repoA, getActiveCwd: () => repoA, isDisposed: () => false,
		emit: message => late && message.evidence?.id === wikiId ? delayed.resolve(message) : emit(message),
		resolveEvidence: (owner, cwd, id) => owner === conversationId && cwd === repoA && !revoked ? sources.get(id) : undefined,
	});
	respond("read_file", msg => service.readFile(msg.path, msg));
	const text = [
		"repo-a publishes the event that repo-b handles to complete the task.",
		"```mermaid\nflowchart LR\nA[repo-a] -->|volume.expanded| B[repo-b]\n```",
		`[repo-a/${filename}:1](#pi-evidence=${producerId}) → [repo-b/${filename}:${targetLine}](#pi-evidence=${deepId})`,
		`[wrong/local.md](#pi-evidence=${wikiId}) · [missing citation](#pi-evidence=ev_00000000000000000000000000000000)`,
	].join("\n\n");
	snapshot({ messages: [{ id: "archive", role: "assistant", content: [{ type: "text", text }] }] });
	const diagram = page.locator(".msg-assistant .mermaid-svg svg").last();
	await diagram.waitFor();
	const diagramText = await diagram.textContent();
	for (const label of ["repo-a", "volume.expanded", "repo-b"]) assert(diagramText.includes(label));
	const producer = page.getByRole("link", { name: `repo-a/${filename}:1`, exact: true }).last();
	const deep = page.getByRole("link", { name: `repo-b/${filename}:${targetLine}`, exact: true }).last();
	const wiki = page.getByRole("link", { name: "wrong/local.md" }).last();
	const preview = page.locator(".fp-evidence");
	await producer.click();
	await preview.locator('[data-line="1"].from-tool').filter({ hasText: 'events.emit("volume.expanded"' }).waitFor();
	assert.match(await preview.locator(".fp-file-path").innerText(), /repo-a\/knowledge-browser\.ts:1/);
	await deep.click();
	const row = preview.locator(`[data-line="${targetLine}"].from-tool`);
	await row.waitFor();
	assert.match(await row.innerText(), /tasks\.complete\(id\)/);
	assert.equal(await row.evaluate(el => Math.abs(el.getBoundingClientRect().top - el.closest(".fp-code").getBoundingClientRect().top) < el.closest(".fp-code").clientHeight), true);
	assert.match(await preview.locator(".fp-file-path").innerText(), /repo-b\/knowledge-browser\.ts:5999–6001/);
	assert.equal(await preview.locator("textarea, [contenteditable=true], .fp-reference, .fp-quote-selection, .fp-header-save").count(), 0);
	assert.equal(await page.locator(".inputbox .attach-chip.current-file").count(), 0);
	const firstRead = sent.find(m => m.type === "read_file" && m.evidenceId === deepId);
	assert(firstRead?.requestId && firstRead.conversationId);
	assert.equal(firstRead.cwd, repoA);
	assert.equal(firstRead.path, "");
	assert.equal(firstRead.line, targetLine);
	await wiki.click();
	await preview.locator('[data-line="1"] .fp-code-text').filter({ hasText: "# Historical note" }).waitFor();
	assert.match(await preview.locator(".fp-file-path").innerText(), /library\/history\.md:1/);
	assert.equal(await page.locator(".single-document-editor:visible").count(), 0);
	await page.getByRole("link", { name: "missing citation" }).click();
	await preview.getByRole("alert").waitFor();
	revoked = true;
	await deep.click();
	await preview.getByRole("alert").waitFor();
	assert.equal(await preview.locator("[data-line]").count(), 0);
	revoked = false;
	await writeFile(join(repoA, "repo-b", filename), "// changed");
	await deep.click();
	await preview.getByText(/原文件内容已更改|source file has changed/i).waitFor();
	assert.equal(await preview.locator("[data-line]").count(), 0);
	late = true;
	await wiki.click();
	await preview.getByRole("status").waitFor();
	const message = await Promise.race([delayed.promise, new Promise((_, reject) =>
		setTimeout(() => reject(Error("Missing evidence response")), 2500).unref())]);
	snapshot({ conversationId: "new-conversation", sessionId: "next-session" });
	await preview.waitFor({ state: "hidden" });
	emit(message);
	await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
	assert.equal(await preview.count(), 0);
});
console.log("PASS historical citations, bounded deep preview, revoked, stale and late replies");
