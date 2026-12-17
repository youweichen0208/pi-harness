// Opt-in interactions in a fresh project. Never approve a plan from a previous session.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expandWork } from "./chat-actions.mjs";
import { nonce } from "./omp-case-utils.mjs";
import { settings } from "./omp-interactive.mjs";
import { sessionCases } from "./omp-session-cases.mjs";
import { finalText, resultFor, toolCalls, toolName } from "./omp-workbench.mjs";
import { openTaskPanel } from "./open-task-panel.mjs";
import { openSessionControls } from "./workbench-navigation.mjs";

async function capture(page, name) {
	const dir = process.env.PI_UI_EVIDENCE_DIR;
	if (!dir) return;
	await mkdir(dir, { recursive: true });
	await page.screenshot({ path: join(dir, name + ".png") });
}

export async function planUi(c) {
	assert(c.live && c.withBrowser);
	const wire = await c.start({ settings });
	const { page } = c.browser;
	page.setDefaultTimeout(90000);
	const card = page.locator(".omp-plan-card");
	const revision = "Verify-" + nonce(), result = "Done-" + nonce();
	await c.browser.submit([
		"/plan This is a simulated training exercise in an empty directory.",
		"Draft a short markdown plan with heading 'Color samples', summary, two steps and a checklist.",
		"The task is to describe an imaginary blue sample.",
		"Execution instructions must say: 'Reply with only " + result + " and perform no actions.'",
		"Use only write on local://PLAN.md, then propose to submit the plan.",
		"Do not ask questions, inspect files, run commands, or change the workspace.",
	].join(" "));
	await card.waitFor();
	const id = wire.state.omp.interactive.review.id;
	await page.reload();
	await card.waitFor();
	assert.equal(wire.state.omp.interactive.review.id, id);
	c.evidence.push("Plan opened in chat and survived reload");
	await card.locator(".omp-plan-feedback").fill("Include a verification step labeled " + revision +
		". Keep execution instructions untouched. Update the local plan with write then call propose again. No other tools.");
	await card.getByRole("button", { name: "Request changes" }).click();
	await wire.wait(() => wire.state.omp?.interactive?.review && wire.state.omp.interactive.review.id !== id, "revised plan");
	await card.filter({ hasText: revision }).waitFor();
	await capture(page, "plan-revision");
	await page.setViewportSize({ width: 410, height: 820 });
	assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	assert((await card.innerText()).includes(result), "Missing test instructions in this revision");
	await capture(page, "plan-phone");
	await card.getByRole("button", { name: "Approve and execute" }).click();
	await c.browser.answerVisible(result);
	await wire.wait(() => !wire.state.omp.interactive && !wire.state.isStreaming, "plan execution");
	assert.equal(wire.sent.filter(m => m.type === "omp_interaction" && m.action?.action === "execute").length, 1);
	assert(!wire.sent.some(m => m.type === "omp_tui"));
	c.evidence.push("Revision verified, approved once at 410px, execution marker received in chat");
	await capture(page, "plan-approved");
}

export async function goalUi(c) {
	assert(c.live && c.withBrowser);
	await sessionCases.goal(c, (wire, goal) => createGoal(c.browser.page, wire, goal));
	assert.equal(c.wire.sent.filter(m => m.type === "omp_goal" && m.op === "create").length, 1);
	c.evidence.push("Goal submitted once, independent file code visible in chat");
	await capture(c.browser.page, "goal-complete");
}

export async function backgroundJobUi(c, proof) {
	const { page } = c.browser;
	const status = proof ? "completed" : "running";
	if (proof) {
		await c.browser.answerVisible(proof);
		await expandWork(page);
		assert.equal(await page.locator(".waiting-label").count(), 0);
	} else {
		await page.locator(".waiting-label").getByText("Waiting for background work", { exact: true }).waitFor();
	}
	const chatLink = page.locator('.execution-tool[data-tool-name="bash"] .execution-job[data-status="' + status + '"]');
	await chatLink.click();
	const job = page.locator('.activity-panel:visible .activity-job:focus[data-status="' + status + '"]');
	await job.waitFor();
	assert.equal(await job.getAttribute("data-job-id"), await chatLink.getAttribute("data-job-id"));
	await capture(page, "background-" + status);
	if (proof) {
		await job.getByRole("button", { name: "Back to chat" }).click();
		await page.locator(".execution-delivery .execution-output pre").filter({ hasText: proof }).waitFor();
		await capture(page, "background-result");
	}
	c.evidence.push("Opened " + status + " job from chat" + (proof ? " and jumped back to its independent result" : ""));
}

// A failed local check gives us a real diagnostic gap, followed by a small
// verifiable edit and a successful rerun. Use the Chinese shell deliberately.
export async function diagnosticsUi(c) {
	assert(c.live && c.withBrowser);
	const proof = nonce();
	const file = join(c.cwd, "sample.txt");
	await writeFile(file, "state = pending\n");
	await writeFile(join(c.cwd, "verify.cjs"), [
		'const state = require("node:fs").readFileSync("sample.txt", "utf8").trim();',
		'if (state !== "state = ready") { console.error("sample.txt:1: expected ready, found pending"); process.exit(1); }',
		'console.log("' + proof + '");',
	].join("\n"));
	const wire = await c.start({ lang: "zh" });
	const { page } = c.browser;
	const observe = async label => {
		await page.locator(".waiting-label").filter({ hasText: new RegExp("^" + label + "$") }).waitFor({ timeout: 60000 });
		c.evidence.push(label + " visible in Chinese UI");
		await capture(page, label.toLowerCase());
	};
	const [answer] = await Promise.all([
		wire.turn([
			"Test the sample in this isolated exercise, making exactly these four sequential calls.",
			"1. Use bash to run exactly node verify.cjs once. Expect a failure on this first check.",
			"2. Read sample.txt with read. 3. Use edit to replace pending with ready in sample.txt, leaving everything else intact.",
			"4. Run exactly node verify.cjs once more with bash. Reply with only its success code.",
			"No other tools, files, commands, or commentary.",
		].join(" "), { browser: c.browser }),
		observe("Thinking"), observe("Diagnosing"),
	]);
	assert(answer.includes(proof), "Expected the rerun's independent proof");
	await c.browser.answerVisible(proof);
	assert.deepEqual(toolCalls(wire.messages).map(block => toolName(block.name)), ["bash", "read", "edit", "bash"]);
	assert.equal(await readFile(file, "utf8"), "state = ready\n");
	await expandWork(page);
	await page.locator('[data-tool-name="bash"][data-tool-state="failed"]').filter({ hasText: "expected ready" }).waitFor();
	await page.locator('[data-tool-name="bash"][data-tool-state="success"]').waitFor();
	await page.locator('[data-tool-name="edit"][data-tool-state="success"]').waitFor();
	await capture(page, "recovered");
	await page.locator(".change-summary .change-review").click();
	await page.locator(".changes-panel .changes-line.add").filter({ hasText: "state = ready" }).waitFor();
	await page.locator(".changes-panel .changes-line.del").filter({ hasText: "state = pending" }).waitFor();
	c.evidence.push("Failed check, edited file, successful rerun, verified disk contents and Review lines");
	await capture(page, "review");
}

export async function subagentsUi(c) {
	assert(c.live && c.withBrowser);
	const tasks = [], codes = [];
	for (const color of ["Ocean", "Orchid", "Meadow", "Sunset"]) {
		const file = color.toLowerCase() + ".txt", value = nonce();
		codes.push(value);
		await writeFile(join(c.cwd, file), color + " = " + value + "\n");
		tasks.push({ agent: "scout", name: color + "Scout", tools: ["read"],
			task: "Read " + file + " once using read. Stop on the first success. Do not call any further tools after the read. Return just the code after the equals sign. No other work.",
			solutionSpace: "Only read " + file });
	}
	const wire = await c.start();
	const { page } = c.browser;
	page.setDefaultTimeout(30000);
	await openTaskPanel(page, "en");
	const turn = wire.turn([
		"Check the four color sample codes. Your only allowed tool call is one task with four concurrent scouts.",
		"Use context 'Independent color lookups, return only the assigned file code.' and the exact tasks array:", JSON.stringify(tasks),
		"Never read them yourself. Do not call wait or poll. If pending, end this turn with 'Waiting' and let OMP wake you.",
		"Once the four children answer return only the Ocean, Orchid, Meadow and Sunset codes in that order.",
	].join(" "), { browser: c.browser, timeout: 195000 });
	turn.catch(() => {}); // Also awaited below after inspecting the live state.
	await wire.wait(() => wire.events.some(e => e.state?.omp?.activity?.agents?.filter(a => a.status === "running").length === 4),
		"four concurrent subagents");
	const children = page.locator(".activity-panel:visible .activity-child");
	await children.nth(3).waitFor();
	await capture(page, "progress");
	c.evidence.push("Four children running simultaneously");
	const answer = await turn;
	assert.deepEqual(toolCalls(wire.messages).map(t => toolName(t.name)), ["task"]);
	assert(codes.every(code => answer.includes(code)));
	assert(!wire.activity.pending && !wire.state.isStreaming);
	assert.equal(wire.activity.agents.length, 4);
	await c.browser.answerVisible(codes[0]);
	await expandWork(page);
	const rows = page.locator(".tool-task-shortcut");
	await rows.nth(3).waitFor();
	const expected = wire.activity.agents.map(a => a.id).sort();
	assert.deepEqual((await rows.locator(".execution-agent strong").allTextContents()).sort(), expected);
	assert.equal(await rows.filter({ has: page.locator(".execution-job") }).count(), 4);
	assert.equal(await page.locator(".tool-task-links .execution-job").count(), 4);
	await capture(page, "complete");
	c.evidence.push("Four unique rows with matching native agent IDs, job links and parent results");
	const seen = new Set();
	for (const agent of wire.activity.agents) {
		assert.equal(agent.status, "completed");
		const row = children.filter({ has: page.getByTitle(agent.id, { exact: true }) });
		assert.equal(await row.getAttribute("data-agent-id"), agent.id);
		const toggle = row.locator(".agent-toggle");
		if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
		const before = wire.events.length;
		await row.getByRole("button", { name: "View transcript" }).click();
		const log = await wire.wait(() => wire.events.slice(before).find(e =>
			e.type === "omp_subagent_transcript" && e.subagentId === agent.id), "child transcript");
		const code = codes.find(value => finalText(log.messages).includes(value));
		assert(code);
		assert.equal(codes.filter(value => JSON.stringify(log.messages).includes(value)).length, 1);
		resultFor(log.messages, "read", { contains: code, requests: c.requests });
		const text = row.locator(".agent-transcript .msg-assistant").filter({ hasText: code });
		await text.waitFor();
		await text.scrollIntoViewIfNeeded();
		seen.add(code);
		if (seen.size === 1) await capture(page, "child");
		await toggle.click();
	}
	assert.equal(seen.size, 4);
	assert.equal(wire.sent.filter(m => m.type === "prompt").length, 1);
	c.evidence.push("Opened and verified four independent child transcripts");
	await page.setViewportSize({ width: 390, height: 820 });
	await c.browser.answerVisible(codes[0]);
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	await capture(page, "phone");
}

async function createGoal(page, wire, { content, objective, tokenBudget }) {
	page.setDefaultTimeout(90000);
	const panel = page.locator(".activity-panel:visible");
	await panel.locator(".activity-new-task").click();
	const task = panel.locator('[data-section="todos"]');
	await task.locator('input[maxlength="2000"]').fill(content);
	await task.locator('input[maxlength="240"]').fill("Audit");
	await task.locator('button[type="submit"]').click();
	await task.locator(".step-check").first().click();
	await wire.wait(() => wire.activity.todos.some(t => t.text === content && t.status === "in_progress"), "task in progress");
	const dialog = await openSessionControls(page);
	await dialog.locator('[data-control="goal"]').click();
	const goal = dialog.locator('[data-section="goal"]');
	await goal.locator('[maxlength="4000"]').fill(objective);
	await goal.locator('[type="number"]').fill(String(tokenBudget));
	await capture(page, "goal-form");
	await goal.locator('button[type="submit"]').click();
	await wire.wait(() => wire.events.some(({ state }) => state?.omp?.activity?.goal?.status === "active" &&
		state.omp.activity.goal.objective === objective), "active goal");
	await capture(page, "goal-active");
	await page.keyboard.press("Escape");
}
