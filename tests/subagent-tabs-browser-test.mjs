import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";

await withSnapshotBrowser([["web", 1480, "en"], ["darwin", 1120, "zh", "graphite"]], async ({
	page, snapshot, respond, sent, emit, base, width, lang,
}) => {
	const group = page.locator('.workspace-overview [data-group="agents"]');
	const row = id => group.locator('[data-agent-id="' + id + '"]');
	const tab = id => page.getByRole("tab", { name: id, exact: true });
	const dock = page.locator(".subagent-dock");
	const current = dock.locator(".subagent-conversation:visible");
	const list = group.locator(".overview-row");
	const files = page.locator(".file-list-host .tree-root");
	const agents = ["One", "Two", "Three", "Four", "Five", "Live", "Worker"].map((id, index) => ({
		id, name: "scout", task: "# Target\nReview " + id + "\n# Change\n" + "web/src/components/".repeat(45),
		status: index < 5 ? "completed" : "running", parentToolCallId: "batch",
	}));
	const event = { id: "Live", at: Date.now(), name: "message_update", detail: "Checking a file" };
	const show = (rows = agents, changes = {}) => snapshot({ isStreaming: true, ...changes }, { agents: rows, agentEvents: [event] });
	const message = (id, text) => ({ id, role: "assistant", content: [{ type: "text", text }] });
	let held;
	let done = false;
	const reply = (msg, messages, before) => emit({
		type: "omp_subagent_transcript", requestId: msg.requestId, subagentId: msg.id, conversationId: msg.conversationId,
		messages, before,
	});
	respond("omp_activity", msg => {
		if (msg.action !== "transcript") return;
		if (held) { held.resolve(msg); return; }
		if (msg.before === 1) return reply(msg, [message("past", "Earlier page")]);
		if (msg.id === "Live") return reply(msg, [
			message("reply", "**Reviewed** sidebar"),
			...(done ? [message("final", "All clear")] : []),
		], 1);
		reply(msg, [message("reply", "Report by " + msg.id)]);
	});
	show();
	await page.locator(".workspace-files-toggle").click();
	await files.waitFor();
	const treeWidth = (await page.locator(".file-list-host").boundingBox()).width;
	const overview = async () => {
		if (await group.isVisible()) return;
		await openTaskPanel(page, lang);
		await page.locator(".workspace-tasks .overview-back").click();
		await group.waitFor();
	};
	await overview();
	await row("Live").waitFor();
	const order = () => list.evaluateAll(rows => rows.map(row => row.dataset.agentId));
	assert.deepEqual(await order(), ["One", "Two", "Live", "Worker"]);
	await group.locator(".overview-all").click();
	assert.deepEqual(await order(), agents.map(a => a.id));
	await group.locator(".overview-heading").press("Enter");
	assert(await row("Live").isHidden());
	await group.locator(".overview-heading").press("Space");
	await row("Live").press("Enter");
	await current.locator("strong").filter({ hasText: "Reviewed" }).waitFor();
	await current.getByText("Checking a file", { exact: true }).waitFor();
	assert.equal(await row("Live").getAttribute("aria-current"), "true");
	assert.equal(await tab("Live").getAttribute("aria-selected"), "true");
	assert(await files.isHidden() && await page.locator(".inputbar textarea").isVisible());
	const left = await page.locator(".messages").boundingBox(), right = await dock.boundingBox();
	assert(left.x + left.width <= right.x + 1 && right.x + right.width <= width + 1);
	assert(right.width > treeWidth && left.width > 350);
	await current.locator(".subagent-brief summary").click();
	assert.match(await current.locator(".subagent-brief p").innerText(), /# Change/);
	await current.locator(".subagent-brief summary").click();
	assert(await current.locator(".subagent-feed").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await current.locator(".subagent-earlier").click();
	await current.getByText("Earlier page").waitFor();
	await current.locator("textarea").fill("Only for Live");
	show([...agents].reverse());
	await overview();
	await row("Worker").click();
	await current.getByText("Report by Worker").waitFor();
	assert.deepEqual(await order(), agents.map(a => a.id), "updates do not shuffle existing rows");
	assert.equal(await current.locator("textarea").inputValue(), "");
	await current.locator("textarea").fill("Only for Worker");
	await tab("Worker").press("ArrowLeft");
	assert.equal(await current.locator("textarea").inputValue(), "Only for Live");
	await current.locator("textarea").press("Enter");
	await current.locator("textarea:placeholder-shown").waitFor();
	await current.locator(".subagent-input button[type=button]").click();
	await tab("Live").press("Home");
	assert.equal(await dock.locator(".subagent-files").getAttribute("aria-selected"), "true");
	await files.waitFor();
	assert.equal((await page.locator(".file-list-host").boundingBox()).width, treeWidth);
	await tab("Live").click();
	await current.getByText("Earlier page").waitFor();
	const actions = sent.filter(m => m.type === "omp_activity" && m.action !== "transcript" && m.action !== "refresh");
	assert.deepEqual(actions, [
		{ type: "omp_activity", id: "Live", conversationId: base.conversationId, action: "steer", text: "Only for Live" },
		{ type: "omp_activity", id: "Live", conversationId: base.conversationId, action: "cancel" },
	]);
	assert(!sent.some(m => m.type === "prompt" || m.type === "abort"));
	done = true;
	show(agents.map(a => a.id === "Live" ? { ...a, status: "completed", durationMs: 2430 } : a));
	await current.getByText("All clear").waitFor();
	assert.equal(await current.locator("strong").filter({ hasText: "Reviewed" }).count(), 1);
	assert(await current.getByText("Earlier page").isVisible());
	assert.equal(await current.locator("textarea").count(), 0);
	await tab("Live").press("Delete");
	await tab("Worker").waitFor();
	assert.equal(await current.locator("textarea").inputValue(), "Only for Worker");
	await dock.locator(".subagent-close").click();
	assert(await files.isHidden());
	await row("Worker").waitFor();
	assert.equal(await dock.count(), 0);
	assert.equal(sent.filter(m => m.action === "cancel").length, 1, "closing tabs never cancels tasks");

	// Wait for the actual wire request, independently of the loading indicator.
	const hold = async id => {
		await overview();
		held = Promise.withResolvers();
		const timer = setTimeout(() => held.reject(Error("Missing transcript for " + id)), 4500);
		try {
			await row(id).click();
			const request = await held.promise;
			assert.equal(request.id, id);
			return request;
		} finally { clearTimeout(timer); }
	};
	const old = await hold("One");
	await hold("Two");
	const latest = await hold("One");
	assert.notEqual(old.requestId, latest.requestId);
	reply(latest, [message("same", "Newest response")]);
	await current.getByText("Newest response").waitFor();
	reply(old, [message("same", "Late response")]);
	const previousSession = await hold("Two");
	assert.equal(await dock.getByText("Late response").count(), 0);
	show(agents, { sessionId: "different-session" });
	await dock.waitFor({ state: "detached" });
	const nextSession = await hold("Two");
	reply(previousSession, [message("same", "Stale session")]);
	reply(nextSession, [message("fresh", "New session")]);
	await current.getByText("New session").waitFor();
	assert.equal(await dock.getByText("Stale session").count(), 0);
	assert.equal(await dock.getByRole("tab").count(), 2, "the new session only contains Files and the current agent");
	await page.setViewportSize({ width: 380, height: 770 });
	await page.locator(".drawer-right.open[data-fluid-drawer] .subagent-conversation:visible").waitFor();
	assert(await current.getByText("New session").isVisible());
	assert.equal(await dock.locator(".subagent-close").count(), 0, "single child drawer has one close control");
	await page.locator(".drawer-right.open .fluid-drawer-close").click();
	await dock.waitFor({ state: "detached" });
	held = undefined;
	await openTaskPanel(page, lang);
	const tasks = page.locator(".drawer-tasks.open");
	await tasks.locator("header select").selectOption("agents");
	await tasks.locator(".activity-child[data-agent-id=Worker] .agent-side").click();
	await current.getByText("Report by Worker").waitFor();
	assert(await current.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
	await page.locator(".drawer-right.open .fluid-drawer-close").click();
	await tasks.locator(".activity-child[data-agent-id=Worker] .agent-side").waitFor();
});
console.log("PASS subagent tabs, stable overview, pagination, scoped drafts, settlement and late responses");
