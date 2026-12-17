import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call } from "./lib/pi-case-utils.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";

for (const [lang, width, theme] of [["en", 1450, "warm"], ["zh", 390, "graphite"], ["zh", 1220, "graphite"], ["en", 320, "warm"]]) {
	await offlineCase("editable tasks and job controls " + lang, async c => {
		const wire = await c.start({ lang, theme }), { page } = c.browser;
		const proof = "Local check complete";
		writeFileSync(join(c.cwd, "run.cjs"), 'console.log("Local check complete"); setTimeout(()=>{},60000)');
		const title = lang === "zh" ? "检查工作区" : "Inspect workspace";
		const label = lang === "zh" ? "运行本地测试" : "Run local tests";
		const command = '"' + process.execPath + '" run.cjs';
		c.reply = (_, n) => n === 1 ? call("bash_task", { label, command }) : "Started.";
		await page.setViewportSize({ width, height: 870 });
		assert.equal(await page.locator("html").getAttribute("data-appearance"), theme === "graphite" ? "dark" : "light");
		assert.equal(await wire.turn(label, { browser: c.browser }), "Started.");
		await openTaskPanel(page, lang);
		const panel = page.locator(".activity-panel:visible");
		await panel.locator(".activity-new-task").click();
		const form = panel.locator(".omp-inline-form:visible");
		await form.locator("input").first().fill(title);
		await form.locator("input").last().fill(lang === "zh" ? "测试" : "Test");
		await form.locator('button[type="submit"]').click();
		const item = panel.locator(".omp-todo-list li").filter({ hasText: title });
		await item.locator(".step-check").click();
		await panel.locator('li[data-step="in_progress"] .step-check').click();
		await panel.locator('li[data-step="completed"]').waitFor();
		assert.equal(await panel.locator("progress").getAttribute("value"), "1");
		const active = panel.locator(".activity-job");
		assert.equal(await active.count(), 1);
		assert.equal(await active.getAttribute("data-status"), "running");
		await active.locator("summary").click();
		const [download] = await Promise.all([page.waitForEvent("download"), active.locator("a[download]").click()]);
		assert.match(readFileSync(await download.path(), "utf8"), new RegExp(proof));
		assert(await panel.evaluate(p => p.scrollWidth <= p.clientWidth + 1));
		if (process.env.PI_UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.PI_UI_EVIDENCE_DIR, "tasks-" + width + ".png") });
		await active.getByRole("button", { name: lang === "zh" ? "停止" : "Stop", exact: true }).click();
		await panel.locator('.activity-job[data-status="cancelled"]').waitFor();
		assert.equal(wire.activity.jobs.length, 1);
		assert.equal(wire.activity.todos[0].status, "completed");
		assert.equal(c.requests.length, 2);
	}, { browser: true });
}
