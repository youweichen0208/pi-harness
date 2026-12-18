import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, stat, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";
import { textOf, resultFor } from "./lib/pi-workbench.mjs";
import { nonce, read } from "./lib/pi-case-utils.mjs";

await offlineCase("workbench data cannot point into a legacy profile", async c => {
	const old = join(c.home, ".omp"), alias = join(c.home, "previous");
	await mkdir(old);
	await symlink(old, alias, "junction");
	const env = testEnv({ ...profileEnv(c.data, { home: c.home }), PI_WEB_CWD: c.cwd, PI_WEB_DATA_DIR: join(alias, "new") });
	await assert.rejects(async () => {
		const server = await startIsolatedHarness({ env });
		await server.stop();
	}, /legacy data directory/);
	assert.deepEqual(await readdir(old), [], "startup must not create keys, Wiki or plugin directories");
}, { noRequests: true });

await offlineCase("workbench", async c => {
	const secret = nonce();
	const old = [join(c.home, ".omp", "agent"), join(c.data, "omp")];
	for (const dir of old) {
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "sentinel"), "preserve " + secret);
	}
	const before = await Promise.all(old.map(dir => stat(join(dir, "sentinel"))));
	const marker = nonce();
	await writeFile(join(c.cwd, "evidence.txt"), marker);
	c.reply = (body, n) => {
		if (n === 1) {
			assert(!JSON.stringify(body).includes(marker));
			return read("evidence.txt");
		}
		assert(JSON.stringify(body).includes(marker));
		const start = wire.events.length;
		return { blocks: [{ thinking: "verified", signature: "fixture" }, {
			text: "round " + n,
			// Wait for the empty block to cross the bridge so this turn covers a
			// genuine incremental update as well as the coalesced provider case.
			beforeText: () => wire.wait(() => wire.events.slice(start).some(frame =>
				frame.state?.streamingMessage?.content.some(b => b.type === "text" && b.text === "")), "empty text block", 5000),
		}] };
	};
	let wire = await c.start({ cycleModels: true });
	const id = wire.id;
	assert(wire.state.runtime.legacyData);
	assert.equal(wire.state.runtime.version, "1.10.0");
	assert(!("omp" in wire.state));
	assert(!wire.state.sessionFile);
	const picker = await wire.request({ type: "pi_model_picker", conversationId: id, requestId: randomUUID(), query: "" },
		m => m.type === "pi_model_picker_result");
	assert.equal(picker.rows.length, 2);
	assert.equal(picker.rows.find(row => row.current).id, c.model);
	const alternative = c.model + "-second";
	wire.send({ type: "set_model", conversationId: id, modelId: "fixture/" + alternative, thinkingLevel: "low" });
	await wire.wait(() => wire.state.model?.id === alternative && wire.state.thinkingLevel === "low", "model selection");
	assert.equal(await wire.turn("Look up the value."), "round 2");
	assert.equal(c.requests[0].model, alternative);
	assert.equal(resultFor(wire.messages, "read", { contains: marker, requests: c.requests }).isError, false);
	const thought = wire.messages.at(-1).content.find(block => block.type === "thinking");
	assert.equal(thought.thinking, "verified");
	assert(thought.ended && thought.durationMs >= 0);
	assert(wire.events.some(m => m.type === "message_delta" && m.assistantMessageEvent.type === "text_delta"));
	const file = wire.state.sessionFile;
	assert(file.startsWith(c.profile));
	const original = await readFile(file, "utf8");
	wire = await c.restart();
	assert.equal(wire.id, id);
	assert(!wire.state.runtime.legacyData);
	assert(wire.state.runtime.readOnly && !wire.state.runtime.runtimeId);
	assert.equal(wire.state.model.id, alternative);
	assert.equal(wire.state.thinkingLevel, "low");
	assert.equal(textOf(wire.messages.at(-1)), "round 2");
	assert.equal(await readFile(file, "utf8"), original);
	assert.equal(c.requests.length, 2);
	assert.equal(await wire.turn("Continuing"), "round 3");
	assert.equal(c.requests.at(-1).model, alternative);
	const html = await wire.request({ type: "prompt", requestId: randomUUID(), text: "/export html" },
		m => m.type === "session_export" || m.type === "notice" && m.level === "error");
	assert.equal(html.type, "session_export", html.text);
	const query = new URLSearchParams({ clientId: c.clientId, conversationId: id, sessionId: id, token: html.token });
	const exported = await fetch(c.url + "/api/session-export?" + query);
	assert.equal(exported.status, 200);
	assert.match(await exported.text(), /id="session-data"/);
	assert(!JSON.stringify([wire.events, c.requests]).includes(secret));
	for (const [i, dir] of old.entries()) {
		const path = join(dir, "sentinel");
		const after = await stat(path);
		assert.equal(after.mtimeMs, before[i].mtimeMs);
		assert.equal(await readFile(path, "utf8"), "preserve " + secret);
	}
});

await offlineCase("concurrent-cli", async c => {
	const held = Promise.withResolvers();
	c.reply = (_, n) => n === 1 ? "baseline" : held.promise;
	const wire = await c.start();
	assert.equal(await wire.turn("Start the original."), "baseline");
	const id = wire.id, file = wire.state.sessionFile;
	try {
		const cli = SessionManager.open(file);
		cli.appendMessage({ role: "user", content: "external idle", timestamp: Date.now() });
		await wire.wait(() => textOf(wire.messages.at(-1)) === "external idle" && wire.state.runtime.readOnly, "idle reparse");
		await wire.submit("hold this");
		await wire.wait(() => c.requests.length === 2, "in-flight turn");
		SessionManager.open(file).appendMessage({ role: "user", content: "external active", timestamp: Date.now() });
		const bytes = await readFile(file);
		await wire.wait(() => wire.state.runtime.conflict, "external conflict");
		held.resolve("detached reply");
		await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "detached reply", "reply in memory");
		assert.deepEqual(await readFile(file), bytes);
		const requestId = randomUUID();
		assert(!(await wire.request({ type: "prompt", requestId, text: "blocked" }, m => m.type === "prompt_result" && m.requestId === requestId)).ok);
		// A CLI can be in the middle of replacing the original. Saving the
		// detached branch must work without parsing or altering that file.
		await writeFile(file, "incomplete");
		const saved = await wire.request({ type: "session_clone", conversationId: id, reqId: randomUUID() },
			m => m.type === "tree_navigate_result");
		assert.equal(saved.status, "ok", saved.error);
		assert.notEqual(wire.id, id);
		assert.equal(textOf(wire.messages.at(-1)), "detached reply");
		assert.equal(await readFile(file, "utf8"), "incomplete");
		await writeFile(file, bytes);
		wire.send({ type: "switch_conversation", id });
		await wire.wait(() => wire.id === id, "return to original");
		const result = await wire.request({ type: "session_reopen", conversationId: id, reqId: randomUUID() }, m => m.type === "tree_navigate_result");
		assert.equal(result.status, "ok");
		assert.equal(textOf(wire.messages.at(-1)), "external active");
		assert(!wire.state.runtime.conflict);
		assert.equal(c.requests.length, 2, "no automatic replay");
	} finally { held.resolve("done"); }
});

await offlineCase("idle-reclaim", async c => {
	c.reply = () => "first";
	const wire = await c.start();
	assert.equal(await wire.turn("Make a persistent session."), "first");
	const file = wire.state.sessionFile;
	for (let i = 0; i < 4; i++) {
		const peer = await c.connect({ clientId: randomUUID() });
		await peer.ready();
		await peer.wait(() => peer.state.runtime.runtimeId, "unique lease");
	}
	await wire.wait(() => wire.state.runtime.readOnly && !wire.state.runtime.runtimeId, "LRU eviction");
	SessionManager.open(file).appendMessage({ role: "user", content: "after eviction", timestamp: Date.now() });
	await wire.wait(() => textOf(wire.messages.at(-1)) === "after eviction", "watch while idle", 5500);
	assert(!wire.state.runtime.runtimeId);
	assert.equal(c.requests.length, 1);
});

await offlineCase("native-compact", async c => {
	const summary = nonce();
	c.reply = (body, n) => {
		if (n <= 3) return "item-" + n;
		if (n === 4) {
			assert(JSON.stringify(body).includes("retain details"));
			return summary;
		}
		assert(JSON.stringify(body.messages).includes(summary));
		return "continued";
	};
	let wire = await c.start({ settings: { compaction: { enabled: true, keepRecentTokens: 128, reserveTokens: 4096 } } });
	for (let i = 1; i <= 3; i++) assert.equal(await wire.turn(("record " + i + " ").repeat(150)), "item-" + i);
	await wire.submit("/compact retain details");
	await wire.wait(() => !wire.state.isStreaming && c.requests.length >= 4, "manual compact");
	const entries = SessionManager.open(wire.state.sessionFile).getBranch();
	assert(entries.some(e => e.type === "compaction" && e.summary.includes(summary)));
	wire = await c.restart();
	assert(wire.state.runtime.readOnly);
	assert.equal(await wire.turn("continue"), "continued");
	assert.equal(c.requests.length, 5);
});

await offlineCase("native-retry", async c => {
	c.reply = (_, n) => n === 1 ? { httpError: 529, type: "overloaded_error", message: "Overloaded" } : "retried";
	const wire = await c.start({ settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 200 } } });
	assert.equal(await wire.turn("retry this"), "retried");
	assert.equal(c.requests.length, 2);
	assert(wire.events.some(m => m.state?.activity?.retrying));
	assert(!wire.activity.retrying && !wire.state.isStreaming && !wire.state.errorMessage);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
});
