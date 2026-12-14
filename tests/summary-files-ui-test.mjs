// Compatibility with saved projections that contain summaryFiles. The current
// OMP wire does not guarantee summary file lists. Exercise lazy tree_content.
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser([["web", 1440, "zh"]], async ({ page, snapshot, respond }) => {
	const readPaths = ["src/notes.ts", "server/serialize.ts"];
	const readRefs = Object.fromEntries(readPaths.map((path, index) => [path, { entryId: "entry-" + index, toolCallId: "read-" + index }]));
	const reads = [];
	respond("tree_content", (request, emit) => {
		reads.push(request.entryId);
		const index = request.entryId.slice(-1);
		emit({ ...request, type: "tree_content_result", entryId: "wrong", content: "WRONG_ENTRY" });
		emit({ ...request, type: "tree_content_result", content: "HISTORICAL_READ_" + index + "\nconst line = " + index + ";" });
	});
	snapshot({ messages: [
		{ id: "c1", role: "assistant", content: [{ type: "text", text: "Keep the transcript readable." }],
			summaryFiles: { read: readPaths, modified: ["server/protocol.ts"], readRefs } },
		{ id: "b1", role: "assistant", content: [{ type: "text", text: "Branch note." }],
			summaryFiles: { read: [], modified: ["docs/ui-design.md"] } },
	] });
	await page.locator(".summary-files").first().waitFor();
	assert.deepEqual(reads, []);
	assert.match(await page.locator(".messages").innerText(), /Keep the transcript readable/);
	const cards = page.locator(".summary-files");
	assert.equal(await cards.count(), 2, "compaction and branch summaries each render a file card");

	const compaction = page.locator(".summary-files").first();
	const groupLabels = await compaction.locator(".summary-files-label").allInnerTexts();
	assert.deepEqual(groupLabels, ["修改文件", "读取文件"], "modified files sort before read files");
	assert.deepEqual(await compaction.locator(".summary-files-count").allInnerTexts(), ["1", "2"]);
	const activityColor = await page.evaluate(() => {
		const probe = document.createElement("span");
		probe.style.color = "var(--chat-muted)";
		probe.style.display = "none";
		document.body.append(probe);
		const color = getComputedStyle(probe).color;
		probe.remove();
		return color;
	});
	const headerColors = await compaction.locator(".summary-files-group > summary").evaluateAll((nodes) => nodes.map((node) => ({
		label: getComputedStyle(node.querySelector(".summary-files-label")).color,
		count: getComputedStyle(node.querySelector(".summary-files-count")).color,
		chevron: getComputedStyle(node.querySelector(".summary-files-chevron")).color,
	})));
	for (const colors of headerColors) {
		assert.equal(colors.label, activityColor, "summary file actions match tool activity colors");
		assert.equal(colors.count, colors.label, "file counts inherit the group title color");
		assert.equal(colors.chevron, colors.label, "the disclosure chevron matches the group title");
	}
	assert.equal(headerColors[1].label, headerColors[0].label, "modified and read group titles share one color");
	const firstHeader = compaction.locator(".summary-files-group > summary").first();
	await firstHeader.hover();
	const hoverColors = await firstHeader.evaluate((node) => ({
		label: getComputedStyle(node.querySelector(".summary-files-label")).color,
		count: getComputedStyle(node.querySelector(".summary-files-count")).color,
		chevron: getComputedStyle(node.querySelector(".summary-files-chevron")).color,
	}));
	assert.equal(hoverColors.count, hoverColors.label, "hover keeps the count and title colors together");
	assert.equal(hoverColors.chevron, hoverColors.label, "hover keeps the chevron and title colors together");
	assert.notEqual(hoverColors.label, headerColors[0].label, "hover still darkens the complete group header");
	await page.mouse.move(0, 0);

	// Historical Read results become the same open content cards as live tool rows.
	const readGroup = compaction.locator(".summary-files-group").nth(1);
	assert.equal(await readGroup.locator(".summary-files-list").isVisible(), false, "file rows start collapsed");
	await readGroup.locator(":scope > summary").click();
	const rows = readGroup.locator("[data-tool-name=read]");
	await rows.first().waitFor();
	await readGroup.locator(".execution-output").nth(1).waitFor();
	assert.equal(await rows.count(), 2);
	const paths = rows.locator(".execution-path");
	assert.deepEqual(await paths.locator(".chat-file-name").allInnerTexts(), readPaths.map(path => path.split("/").at(-1)));
	assert.deepEqual(await paths.locator(".change-directory").allInnerTexts(), readPaths.map(path => path.split("/")[0]));
	assert.deepEqual(await paths.evaluateAll((nodes) => nodes.map((node) => node.title)), readPaths);
	const readCards = rows.locator(".execution-output");
	assert.match(await readCards.nth(0).innerText(), /HISTORICAL_READ_0/);
	assert.match(await readCards.nth(1).innerText(), /HISTORICAL_READ_1/);
	assert.equal(await readGroup.locator(".summary-files-path").count(), 0, "resolved reads show content instead of another path-only row");

	const branch = page.locator(".summary-files").nth(1);
	assert.deepEqual(await branch.locator(".summary-files-label").allInnerTexts(), ["修改文件"]);
	await branch.locator(".summary-files-group > summary").click();
	assert.deepEqual(await branch.locator(".summary-files-list > li > .summary-files-path").allInnerTexts(), ["docs/ui-design.md"]);

	assert.deepEqual(reads.sort(), ["entry-0", "entry-1"]);
	assert(!await page.locator(".messages").getByText("WRONG_ENTRY", { exact: false }).count());
});
console.log("PASS historical summary file grouping, lazy reads and request correlation");
