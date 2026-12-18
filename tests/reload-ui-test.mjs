/** Native plugin discovery and compatibility rendering for persisted SDK notices. */
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { offlineCase } from "./lib/pi-suite.mjs";
import { nonce, read } from "./lib/pi-case-utils.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";

await offlineCase("reload-ui", async c => {
	const stamp = nonce();
	c.reply = body => JSON.stringify(body.messages).includes(stamp) ? stamp : read("skill://reload-probe");
	const wire = await c.start({ lang: "zh" });
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	const skill = page.locator(".slash-name", { hasText: "/skill:reload-probe" });
	const hasSkill = commands => commands.some(command => command.source === "skill" && command.name === "skill:reload-probe");
	const initial = await wire.wait(() => wire.events.findLast(e => e.type === "slash_commands")?.commands, "initial command inventory");
	assert(initial.some(command => command.name === "reload" && command.source === "builtin"));
	assert(!hasSkill(initial));
	await input.fill("draft");
	assert.equal(await page.locator(".composer-hint").count(), 0);

	async function reload(added) {
		const before = wire.events.length, sent = wire.sent.length, requests = c.requests.length;
		await c.browser.waitForComposer();
		await input.fill("/reload ");
		await input.press("Enter");
		const prompt = await wire.wait(() => wire.sent.slice(sent).find(m => m.type === "prompt"), "reload from the composer");
		assert.equal(prompt.text, "/reload");
		const receipt = await wire.wait(() => wire.events.slice(before).find(e => e.type === "prompt_result" && e.requestId === prompt.requestId && e.receipt !== "processing"), "reload command receipt");
		assert(receipt.ok && receipt.commandExecuted && receipt.attachmentsConsumed === false);
		const statuses = wire.events.slice(before).filter(e => e.type === "reload_status" && e.conversationId === wire.id && e.requestId === prompt.requestId);
		assert.deepEqual(statuses.map(e => e.phase), ["running", "done"]);
		assert.equal(statuses[1].resources.skills.includes("reload-probe"), added);
		await page.locator(".reload-event .reload-mark").first().waitFor();
		await wire.wait(() => wire.events.slice(before).some(e => e.type === "slash_commands" && hasSkill(e.commands) === added), "updated command inventory without refresh", 5000);
		assert(!wire.sent.slice(sent).some(m => m.type === "get_commands"), "the update must arrive without a manual request");
		assert.equal(c.requests.length, requests, "resource reload is a local command");
		await c.browser.waitForComposer("");
		assert.equal(await input.inputValue(), "");
		await input.fill("/reload-pr");
		if (added) await skill.waitFor();
		else assert.equal(await skill.count(), 0);
	}

	const directory = join(c.profile, "skills", "reload-probe");
	await mkdir(directory, { recursive: true });
	await writeFile(join(directory, "SKILL.md"), `---
name: reload-probe
description: Temporary reload probe
---
Reply with exactly ${stamp}.`);
	await reload(true);
	const sentBeforePicking = wire.sent.filter(m => m.type === "prompt").length;
	await input.fill("Verify the instruction.");
	await openWorkbenchView(page, "skills");
	const picker = page.locator('[data-resource="skills"]');
	await picker.locator('[data-command="skill:reload-probe"]').click();
	assert.equal(await input.inputValue(), "/skill:reload-probe Verify the instruction.");
	assert.equal(wire.sent.filter(m => m.type === "prompt").length, sentBeforePicking, "selection edits the draft without sending");
	const answer = await wire.turn("/skill:reload-probe Verify the instruction.", { browser: c.browser });
	assert.equal(answer.trim(), stamp);
	assert(c.requests.some(request => JSON.stringify(request.messages).includes(stamp)));
	await page.locator(".msg-assistant .msg-text", { hasText: stamp }).waitFor();
	await rm(directory, { recursive: true });
	await reload(false);
	await openWorkbenchView(page, "skills");
	await picker.waitFor();
	assert.equal(await picker.locator('[data-command="skill:reload-probe"]').count(), 0);
	await page.keyboard.press("Escape");
	c.evidence.push("native reload notice, browser autocomplete add and remove, refreshed skill execution");

	// Stored events stay scoped and readable when reconnecting.
	const prior = { type: "reload_status", phase: "done", conversationId: wire.id, timestamp: Date.now(),
		extensions: 1, skills: 2, prompts: 0, durationMs: 1700,
		resources: { extensions: ["demo"], skills: ["a", "b"], prompts: [] } };
	await page.evaluate(events => sessionStorage.setItem("pi-harness:reload-events", JSON.stringify(events)), [
		{ ...prior, requestId: randomUUID() },
		{ ...prior, requestId: randomUUID(), errors: [{ path: "broken.ts", message: "Invalid extension" }] },
		{ ...prior, requestId: randomUUID(), conversationId: randomUUID() },
	]);
	await page.reload();
	const done = page.locator(".reload-event:not(.failed)");
	await done.waitFor();
	assert.equal(await page.locator(".reload-event").count(), 2);
	assert.equal(await done.locator(".reload-command code").textContent(), "/reload");
	assert.match(await done.locator(".reload-event-line").textContent(), /已重新加载.*扩展 1 · 技能 2 · 提示模板 0 · 1\.7s/);
	assert.match(await done.getAttribute("title"), /技能：a, b/);
	const failed = page.locator(".reload-event.failed");
	assert.match(await failed.locator(".reload-event-line").textContent(), /加载出错/);
	await failed.locator(".reload-errors summary").click();
	assert.match(await failed.locator(".reload-errors").innerText(), /broken\.ts[\s\S]*Invalid extension/);
	await page.setViewportSize({ width: 390, height: 780 });
	await page.waitForFunction(() => innerWidth === 390 && document.documentElement.scrollWidth <= innerWidth + 1);
	c.evidence.push("session-scoped reload summaries, failure details and mobile width");
}, { browser: true });
