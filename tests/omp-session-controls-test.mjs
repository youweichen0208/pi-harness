// Session controls must change OMP's persisted state or next request. A WS
// receipt or a toggled checkbox alone is insufficient evidence.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, nonce } from "./lib/omp-case-utils.mjs";
import { textOf } from "./lib/omp-workbench.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("session-controls", async c => {
	const fact = nonce(), aside = nonce(), question = nonce(), ignored = nonce(), cancelled = nonce(), branch = nonce();
	const hold = Promise.withResolvers(), foreground = Promise.withResolvers();
	const queued = "deliver-" + nonce();
	c.reply = (body, n) => {
		const input = JSON.stringify(body.messages);
		if (n === 1) return fact;
		if (n >= 2 && n <= 4) {
			assert(input.includes(fact), "Side question lacks the current context");
			// OMP includes the catalog to reuse the prompt cache, but the
			// ephemeral turn must drop a tool call even if the model emits one.
			assert.deepEqual(body.tools, c.requests[0].tools);
			assert(input.includes([question, ignored, cancelled][n - 2]));
			if (n === 3) return call("write", { path: "ignored.txt", content: ignored });
			return n === 2 ? aside : hold.promise;
		}
		for (const token of [question, aside, ignored, cancelled]) assert(!input.includes(token));
		if (n === 5) return branch;
		if (n === 6) {
			assert(!input.includes(fact) && !input.includes(branch), "Cleared messages leaked into the next prompt");
			return "new context";
		}
		if (n === 7) return foreground.promise;
		if (n === 8) {
			assert.equal(input.split(queued).length - 1, 1);
			return "queue drained";
		}
	};
	let wire = await c.start();
	const conversationId = wire.id;
	const treeRequest = async (type, extra = {}) => {
		const reqId = randomUUID();
		const response = await wire.request({ type, conversationId, reqId, ...extra }, e => e.reqId === reqId);
		if (type === "tree_get") assert.equal(response.type, "tree");
		else assert.equal(response.status, "ok", response.error);
		return response;
	};
	const settings = wire.state.runSettings;
	// v19.5.1 exposes setters but no getters for these overrides.
	assert.equal(settings.autoRetry, undefined);
	assert.equal(settings.cacheWarming, undefined);
	const update = {
		autoRetry: false,
		autoCompaction: !settings.autoCompaction, followUpMode: settings.followUpMode === "all" ? "one-at-a-time" : "all",
		interruptMode: settings.interruptMode === "wait" ? "immediate" : "wait",
	};
	wire.send({ type: "set_run_settings", conversationId, ...update });
	await wire.wait(() => Object.entries(update).every(([key, value]) => wire.state.runSettings[key] === value), "run settings");
	wire.send({ type: "set_cache_warming", mode: "off" });
	await wire.wait(() => wire.state.runSettings.cacheWarming === "off", "native cache override");
	assert.equal(await wire.turn("Record the primary fact."), fact);
	const copyId = randomUUID();
	const copy = await wire.request({ type: "omp_last_assistant", conversationId, requestId: copyId },
		e => e.type === "omp_last_assistant_result" && e.requestId === copyId);
	assert.equal(copy.conversationId, conversationId);
	assert.equal(copy.text, fact);
	const file = wire.state.sessionFile;
	const name = "Session " + nonce();
	await wire.request({ type: "rename_session", path: file, name }, e => e.type === "sessions" && e.sessions.some(s => s.path === file && s.name === name));

	await wire.submit("/btw " + question);
	const record = await wire.wait(() => wire.activity.questions.find(q => q.question === question && q.status === "complete"), "side answer");
	assert.equal(record.answer, aside);
	assert(wire.activity.events.some(e => e.name === "btw_record"));
	wire.action("btw", { text: ignored });
	await wire.wait(() => wire.activity.questions.some(q => q.question === ignored && q.status !== "running"), "ignored side tool");
	await assert.rejects(readFile(join(c.cwd, "ignored.txt")), { code: "ENOENT" });
	assert(!wire.events.some(e => e.type === "tool_status"));
	try {
		wire.action("btw", { text: cancelled });
		const pending = await wire.wait(() => c.requests.length === 4 && wire.activity.questions.find(q => q.question === cancelled && q.status === "running"), "second side question");
		wire.action("btw_cancel", { id: pending.id });
		await wire.wait(() => wire.activity.questions.some(q => q.id === pending.id && q.status === "cancelled"), "side cancellation");
	} finally { hold.resolve("late answer"); }
	assert.equal(await wire.turn("Create another branch point."), branch);
	const jsonl = await readFile(file, "utf8");
	// v19 may keep a side completion for cost accounting. That doesn't
	// authorize adding the exchange to ordinary messages or future prompts.
	const sideTokens = [question, aside, ignored, cancelled];
	const checkJournal = raw => {
		for (const line of raw.trimEnd().split("\n")) {
			if (!sideTokens.some(token => line.includes(token))) continue;
			const { completion, ...entry } = JSON.parse(line);
			assert.equal(entry.type, "model_usage");
			assert.equal(entry.purpose, "btw");
			assert(!sideTokens.some(token => JSON.stringify(entry).includes(token)));
			assert(completion);
		}
	};
	checkJournal(jsonl);
	assert(!sideTokens.some(token => JSON.stringify(wire.messages).includes(token)));
	await wire.submit("/export jsonl");
	const download = await wire.wait(() => wire.events.find(e => e.type === "session_export"), "active branch export");
	const url = c.url + "/api/session-export?" + new URLSearchParams({
		conversationId, sessionId: download.sessionId, clientId: c.clientId, token: download.token,
	});
	const response = await fetch(url);
	assert.equal(response.status, 200);
	const exported = await response.text();
	checkJournal(exported);
	assert(exported.includes(fact) && exported.includes(branch));
	c.evidence.push(exported.includes(aside) ? "side completion present in exported model_usage" : "side completion absent from export");
	assert(jsonl.includes(fact) && jsonl.includes(branch));
	const first = (await treeRequest("tree_get", { filter: "all" })).nodes.find(n => n.kind === "assistant" && n.onActivePath);
	assert(first, "Expected assistant entry");
	const label = "checkpoint-" + nonce();
	await treeRequest("tree_label", { entryId: first.id, label });
	const labeled = await treeRequest("tree_get", { filter: "labeled-only", query: label });
	assert.deepEqual(labeled.nodes.map(n => [n.id, n.label]), [[first.id, label]]);
	await treeRequest("tree_navigate", { targetId: first.id, summary: "none" });
	assert(JSON.stringify(wire.messages).includes(fact) && !JSON.stringify(wire.messages).includes(branch));
	wire = await c.restart();
	assert.equal(wire.id, conversationId);
	assert.equal(wire.state.runSettings.autoRetry, undefined);
	assert.equal(wire.state.runSettings.cacheWarming, undefined);
	assert(wire.activity.questions.some(q => q.id === record.id && q.answer === aside && q.status === "complete"));
	assert(wire.activity.questions.some(q => q.question === cancelled && q.status === "cancelled" && !q.answer.includes("late answer")));
	const list = await wire.request({ type: "list_sessions" }, e => e.type === "sessions");
	assert(list.sessions.some(s => s.path === file && s.name === name));
	wire.action("clear_context");
	await wire.wait(() => !wire.messages.some(m => m.role === "user" || m.role === "assistant"), "cleared context");
	assert.equal(wire.id, conversationId);
	assert.equal(wire.state.sessionFile, file);
	assert.equal(await wire.turn("Start over."), "new context");
	assert.equal(c.requests.length, 6);
	try {
		await wire.submit("Start the foreground request.");
		await wire.wait(() => c.requests.length === 7 && wire.state.isStreaming, "foreground turn");
		await wire.submit(queued, { queue: true });
		await wire.wait(() => wire.state.queue.followUp.includes(queued), "queued follow-up");
		wire.send({ type: "abort_and_deliver_queue", conversationId });
		await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "queue drained", "immediate queue delivery");
	} finally { foreground.resolve("late foreground answer"); }
	assert.equal(c.requests.length, 8);
	assert.deepEqual(wire.state.queue.followUp, []);
	assert.equal(wire.messages.filter(m => m.role === "user" && textOf(m).includes(queued)).length, 1);
	assert(!JSON.stringify(wire.messages).includes("late foreground answer"));
	c.evidence.push("run settings, side history and cancellation, rename, label, rewind, restart, context reset and immediate delivery");
});

await offlineCase("tui-catalogs", async c => {
	c.reply = () => "saved";
	const wire = await c.start();
	await wire.turn("Save one turn for the native TUI.");
	const conversationId = wire.id, current = wire.state.model.id;
	const addNativeEntries = async key => {
		const file = join(c.profile, "models.yml");
		const models = JSON.parse(await readFile(file, "utf8"));
		const provider = Object.values(models.providers)[0];
		provider.models.push({ ...provider.models[0], id: key, name: key });
		await writeFile(file, JSON.stringify(models));
		const skill = join(c.profile, "skills", key);
		await mkdir(skill, { recursive: true });
		await writeFile(join(skill, "SKILL.md"), "---\nname: " + key + "\ndescription: Temporary catalog entry\n---\nReply with OK.");
	};
	const verify = async (start, key) => {
		await wire.wait(() => {
			const events = wire.events.slice(start);
			return events.some(e => e.type === "models" && e.models.some(m => m.id.endsWith("/" + key))) &&
				events.some(e => e.type === "slash_commands" && e.commands.some(cmd => cmd.source === "skill" && cmd.name.includes(key)));
		}, "updated native commands and models after " + key, 4500);
		assert.equal(wire.state.model.id, current);
		assert.equal(wire.id, conversationId);
		assert.equal(c.requests.length, 1, "Restoring a catalog must not replay the last prompt");
	};
	wire.send({ type: "omp_tui", action: "open", conversationId });
	await wire.wait(() => wire.state.omp.tui === "active" && wire.events.some(e => e.type === "omp_tui_output"), "official TUI");
	await addNativeEntries("after-tui");
	const start = wire.events.length;
	wire.send({ type: "omp_tui", action: "close", conversationId });
	await wire.wait(() => !wire.state.omp.tui && wire.state.omp.ready, "TUI return");
	await verify(start, "after-tui");
	await addNativeEntries("after-reopen");
	const again = wire.events.length;
	const result = await wire.request({ type: "session_reopen", conversationId, reqId: "refresh" },
		e => e.type === "tree_navigate_result" && e.reqId === "refresh");
	assert.equal(result.status, "ok");
	await verify(again, "after-reopen");
	c.evidence.push("TUI return and reopen refresh native skills and models without changing the selected model");
});
