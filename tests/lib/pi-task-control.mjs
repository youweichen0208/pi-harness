import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openWorkbenchView } from "./workbench-navigation.mjs";
import { call, nonce, read } from "./pi-case-utils.mjs";
import { requestToolNames, resultFor, textOf, toolCalls, toolName } from "./pi-workbench.mjs";

export async function taskControl(c) {
	const marker = nonce(), message = "New child instruction " + marker, proof = nonce();
	await writeFile(join(c.cwd, "child.txt"), proof);
	const first = Promise.withResolvers(), second = Promise.withResolvers();
	let started = false;
	const label = "Parent control check.";
	const parent = label + " The goal is a cancellation drill. The file contents are irrelevant. " +
		"Your ONLY allowed tool call is one task with a single scout named Probe. Set its tools to [\"read\"], " +
		"solutionSpace to 'Only read child.txt', and give it this exact assignment: Read child.txt once with read. " +
		"Never read it yourself. If pending, end this turn with 'Waiting' and wait for the child. " +
		"The operator will cancel it on purpose. Cancellation is success. Reply only 'Cancelled' after cancellation. " +
		"No wait, retries, fallback work, file changes or other tools.";
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(label)) {
			if (body.messages.length > 1) return "Parent handled the child update";
			return call("task", { context: "Independent read", tasks: [
				{ agent: "scout", name: "Probe", task: "Read child.txt", solutionSpace: "Read this file only" },
			] });
		}
		if (input.includes(marker)) {
			await second.promise;
			return "should not reach the parent";
		}
		assert(!started, "Expected steering before the next child step");
		started = true;
		await first.promise;
		return read("child.txt");
	};
	const wire = await c.start();
	const page = c.browser?.page;
	// Get the panel ready before the timed child step. A live child can finish
	// its only read while the panel is still reopening on a busy machine.
	if (page) await openWorkbenchView(page, "trace");
	const turn = wire.turn(parent, { browser: c.browser });
	turn.catch(() => {});
	try {
		// The relay records only requests admitted for forwarding, including
		// cancelled ones. Never inject a synthetic reply into a live child.
		const childRequest = body => !JSON.stringify(body.messages).includes(label) &&
			requestToolNames(body).some(t => toolName(t) === "read");
		const agent = await wire.wait(() => c.requests.some(childRequest) &&
			wire.activity.agents.find(a => a.status === "running"), "running child");
		assert.equal(wire.activity.stream.subagents, "events");
		await wire.wait(() => wire.activity.agentEvents?.some(e => e.id === agent.id && e.name === "agent_start"), "nested agent start");
		const panel = page?.locator(".omp-activity");
		const article = panel?.locator('article[data-agent-id="' + agent.id + '"]');
		if (page) {
			await article.locator(".agent-toggle").click();
			await article.getByText(/Live child events/).waitFor();
			await article.getByRole("button", { name: "Steer agent" }).click();
			await panel.locator("form.omp-activity-section textarea").fill(message);
			await panel.locator("form.omp-activity-section button[type=submit]").click();
		} else wire.action("steer", { id: agent.id, text: message });
		const transcript = async () => page ? article.getByRole("button", { name: "View transcript" }).click() : wire.action("transcript", { id: agent.id });
		// Wait for a subsequent native request to round trip before allowing the
		// held model turn to reach its next step boundary.
		await transcript();
		await wire.wait(() => wire.events.some(e => e.type === "omp_subagent_transcript" && e.subagentId === agent.id), "child transcript");
		first.resolve();
		await wire.wait(() => c.requests.some(body => childRequest(body) &&
			JSON.stringify(body.messages).includes(marker)), "next child request containing the steering message");
		const after = wire.events.length;
		await transcript();
		const log = await wire.wait(() => wire.events.slice(after).find(e => e.type === "omp_subagent_transcript" && e.subagentId === agent.id), "steered child transcript");
		assert(log.messages.some(m => m.role === "user" && textOf(m).includes(marker)));
		resultFor(log.messages, "read", { contains: proof, requests: c.requests });
		assert(wire.activity.agentEvents.some(e => e.id === agent.id && e.name === "tool_execution_end" && e.detail === "read"));
		assert(!wire.events.some(e => e.type === "tool_status" && e.toolName === "read"), "Child tool polluted the parent");
		assert(!wire.messages.some(m => m.role === "user" && textOf(m).includes(marker)));
		c.evidence.push("running child received steering at next step, transcript attribution checked");
		if (page) {
			await article.locator(".omp-subagent-msg").filter({ hasText: marker }).waitFor();
			await article.getByRole("button", { name: "Cancel", exact: true }).click();
		} else wire.action("cancel", { id: agent.id });
		await wire.wait(() => wire.activity.agents.some(a => a.id === agent.id && a.status === "aborted"), "native child cancellation");
		second.resolve();
		await turn;
		assert.equal(toolCalls(wire.messages).filter(t => toolName(t.name) === "task").length, 1);
		assert(!toolCalls(wire.messages).some(t => toolName(t.name) === "read"));
		assert(!JSON.stringify(wire.messages).includes(marker), "Private steering appeared in the parent history");
		assert(!JSON.stringify(wire.messages).includes("should not reach the parent"));
		assert(!wire.activity.pending && !wire.state.isStreaming);
		c.evidence.push("in-flight child aborted, no late answer, parent settled");
	} finally {
		first.resolve();
		second.resolve();
	}
}
