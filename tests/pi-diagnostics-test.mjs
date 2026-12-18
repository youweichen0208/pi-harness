import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { writeProfile } from "./lib/pi-profile.mjs";
import { call, nonce } from "./lib/pi-case-utils.mjs";
import { requestToolNames } from "./lib/pi-workbench.mjs";

await offlineCase("built-in codemode and tool-search activate, forward nested tool calls, and obey plan guard", async c => {
	const secret = nonce();
	await writeFile(join(c.cwd, "note.txt"), secret);
	let calls = 0;
	c.reply = (body, n) => {
		calls = n;
		const names = requestToolNames(body);
		if (n === 1) {
			assert(names.includes("codemode"), "expected built-in codemode tool in " + names.join(","));
			assert(names.includes("tool_search"), "expected built-in tool_search tool in " + names.join(","));
			return call("codemode", { code: 'return await tools.read({ path: "note.txt" });' });
		}
		if (n === 2) {
			assert(JSON.stringify(body.messages).includes(secret));
			return "codemode-ok";
		}
		assert(!names.includes("codemode"), "plan mode must block codemode");
		assert(!names.includes("tool_search"), "plan mode must block tool_search");
		return "plan-ok";
	};
	const wire = await c.start({ settings: { defaultTools: ["read", "codemode", "tool_search"] } });
	assert.equal(await wire.turn("Run codemode"), "codemode-ok");
	const nested = wire.events.filter(e => e.type === "tool_status" && e.toolName === "read" && e.parentToolCallId);
	assert(nested.length >= 1, "expected nested read tool_status with parentToolCallId");
	await wire.submit("/plan");
	assert(!wire.state.tools.includes("codemode"));
	assert(!wire.state.tools.includes("tool_search"));
	assert.equal(await wire.turn("Inspect plan"), "plan-ok");
	assert.equal(calls, 3);
	c.evidence.push("built-in codemode and tool_search active, nested parentToolCallId forwarded, plan blocked both");
});

await offlineCase("startup, reload, model fallback, and models.json diagnostics are surfaced without being swallowed", async c => {
	await mkdir(join(c.profile, "extensions"), { recursive: true });
	await mkdir(join(c.profile, "skills", "bad-skill"), { recursive: true });
	await writeFile(join(c.profile, "extensions", "broken-ext.js"), 'throw new Error("broken-ext-init-marker");\n');
	// Missing description triggers a Pi skill validation diagnostic.
	await writeFile(join(c.profile, "skills", "bad-skill", "SKILL.md"), "---\nname: bad-skill\n---\nBody.\n");
	// Invalid project settings.json triggers settingsManager.drainErrors().
	await mkdir(join(c.cwd, ".pi"), { recursive: true });
	await writeFile(join(c.cwd, ".pi", "settings.json"), "{ invalid json");

	c.reply = () => "diag-ok";
	const wire = await c.start();
	await wire.wait(
		() => wire.events.some(e => e.type === "notice" && /broken-ext\.js/.test(e.text) && /broken-ext-init-marker/.test(e.text)),
		"broken extension startup diagnostic",
	);
	await wire.wait(
		() => wire.events.some(e => e.type === "notice" && e.level === "warning" && /settings\.json/i.test(e.text)),
		"invalid settings.json startup diagnostic",
	);
	await wire.wait(
		() => wire.events.some(e => e.type === "notice" && e.level === "warning" && /bad-skill|description/i.test(e.text)),
		"invalid skill startup diagnostic",
	);

	// /reload must include both errors and warnings (skill/settings diagnostics), not only extension errors.
	const beforeReload = wire.events.length;
	await wire.submit("/reload");
	const reloadDone = await wire.wait(
		() => wire.events.slice(beforeReload).find(e => e.type === "reload_status" && e.phase === "done"),
		"reload_status done",
	);
	assert(reloadDone.errors?.some(item => /broken-ext/.test(item.path) && /broken-ext-init-marker/.test(item.message)),
		"reload errors should include broken extension");
	assert(reloadDone.warnings?.some(item => /settings\.json|bad-skill|description/i.test(item.path + " " + item.message)),
		"reload warnings should include settings/skill diagnostics");

	// Write a turn, then overwrite the session's model_change with a nonexistent model and reopen to trigger modelFallbackMessage.
	assert.equal(await wire.turn("seed history"), "diag-ok");
	const sessionFile = wire.state.sessionFile;
	const { readFileSync } = await import("node:fs");
	const lines = readFileSync(sessionFile, "utf8").trim().split("\n").map(l => JSON.parse(l));
	const lastId = lines.at(-1).id;
	lines.push({
		type: "model_change",
		id: randomUUID().slice(0, 8),
		parentId: lastId,
		timestamp: new Date().toISOString(),
		provider: "fixture",
		modelId: "retired-model-xyz",
	});
	await writeFile(sessionFile, lines.map(l => JSON.stringify(l)).join("\n") + "\n");
	const reloadedWire = await c.restart();
	// Opening/sending triggers worker start on the resumed file, which produces modelFallbackMessage.
	await reloadedWire.submit("/reload");
	await reloadedWire.wait(
		() => reloadedWire.events.some(e => e.type === "notice" && e.level === "warning" && /Could not restore model.*retired-model-xyz/.test(e.text)),
		"modelFallbackMessage diagnostic",
	);

	// Corrupt models.json via the isolated fixture helper and verify pi_model_catalog_result returns an explicit error diagnostic.
	writeProfile(c.profile, "{ bad models json");
	const catReq = randomUUID();
	const catRes = await reloadedWire.request(
		{ type: "pi_model_catalog", conversationId: reloadedWire.id, requestId: catReq },
		e => e.type === "pi_model_catalog_result" && e.requestId === catReq,
	);
	assert.equal(catRes.unavailable, true);
	assert(typeof catRes.error === "string" && /models\.json|parse/i.test(catRes.error), "expected models.json parse diagnostic, got: " + JSON.stringify(catRes));
	c.evidence.push("startup, reload warnings, modelFallbackMessage, and models.json error surfaced");
});

await offlineCase("auto_retry and compaction failure payloads preserve attempt and error details", async c => {
	c.reply = (body, n) => {
		if (n === 1) return { httpError: 529, type: "overloaded_error", message: "provider-overloaded-retry-marker" };
		if (n === 2) return "recovered-after-retry";
		return { httpError: 500, type: "api_error", message: "compaction-backend-failure-marker" };
	};
	const wire = await c.start({ settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 25 }, compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 4096 } } });
	assert.equal(await wire.turn("Trigger retry"), "recovered-after-retry");
	const retryNotice = wire.events.find(e => e.type === "notice" && e.level === "warning" && /provider-overloaded-retry-marker/.test(e.text));
	assert(retryNotice, "expected auto_retry_start warning notice with provider error");
	const retryEvent = wire.activity.events.find(e => e.name === "auto_retry_start");
	assert(retryEvent?.detail && /provider-overloaded-retry-marker/.test(retryEvent.detail), "expected activity retry event detail");

	const beforeCompact = wire.events.length;
	await wire.submit("/compact").catch(() => {});
	await wire.wait(
		() => wire.events.slice(beforeCompact).some(e => e.type === "notice" && e.level === "error" && /compaction-backend-failure-marker|Cannot compact|Nothing to compact/i.test(e.text)),
		"compaction error surfaced",
	);
	c.evidence.push("auto_retry_start detail and compaction failure surfaced");
});

await offlineCase("extension hook errors include source and event; worker uncaught crashes preserve diagnostic detail", async c => {
	await mkdir(join(c.profile, "extensions"), { recursive: true });
	await writeFile(join(c.profile, "extensions", "hook-fail.js"), `export default function (pi) {
	pi.on("turn_start", () => { throw new Error("turn-hook-boom-marker"); });
	pi.registerCommand("crash-worker", {
		description: "Crash worker asynchronously",
		handler: async () => {
			setTimeout(() => { throw new Error("uncaught-worker-crash-marker"); }, 20);
		},
	});
}\n`);
	c.reply = () => "after-hook-error";
	const wire = await c.start();
	await wire.submit("Trigger hook error");
	const hookError = await wire.wait(
		() => wire.events.find(e => e.type === "notice" && e.level === "error" &&
			/hook-fail\.js/.test(e.text) && /turn_start/.test(e.text) && /turn-hook-boom-marker/.test(e.text)),
		"extension onError notice with source and event",
	);
	assert(hookError);
	await wire.wait(() => !wire.state.isStreaming && wire.messages.some(m => m.role === "assistant"), "settled after hook error");

	const beforeCrash = wire.events.length;
	await wire.submit("/crash-worker").catch(() => {});
	const crashNotice = await wire.wait(
		() => wire.events.slice(beforeCrash).find(e => e.type === "notice" && e.level === "error" && /uncaught-worker-crash-marker/.test(e.text)),
		"worker uncaught crash diagnostic",
	);
	assert.match(crashNotice.text, /exited/);
	c.evidence.push("extension onError context and worker uncaught crash reason surfaced");
});

await offlineCase("Pi TUI startup failure includes CLI diagnostic output instead of generic bind timeout", async c => {
	await mkdir(join(c.profile, "extensions"), { recursive: true });
	await writeFile(join(c.profile, "extensions", "tui-break.js"), 'throw new Error("tui-cli-startup-boom");\n');
	c.reply = () => "web-seed";
	const wire = await c.start();
	assert.equal(await wire.turn("seed"), "web-seed");
	const beforeTui = wire.events.length;
	wire.send({ type: "pi_tui", action: "open", conversationId: wire.id, cols: 100, rows: 28 });
	const tuiError = await wire.wait(
		() => wire.events.slice(beforeTui).find(e => e.type === "notice" && e.level === "error" && /Pi TUI did not bind/.test(e.text)),
		"TUI startup failure notice",
	);
	assert.match(tuiError.text, /tui-cli-startup-boom|tui-break\.js/, "expected real CLI startup error in TUI notice, got: " + tuiError.text);
	c.evidence.push("TUI startup failure preserved CLI stderr output");
});

await offlineCase("failed subagent persists error reason on PiAgent for UI visibility", async c => {
	const root = nonce();
	c.reply = body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(root)) {
			return body.messages.length > 1 ? "parent-handled-child-error"
				: call("task", { tasks: [{ name: "Failing Child", task: "fail immediately", tools: ["read"] }] });
		}
		return { httpError: 400, type: "invalid_request_error", message: "child-provider-error-marker" };
	};
	const wire = await c.start({ settings: { retry: { enabled: false } } });
	assert.equal(await wire.turn(root), "parent-handled-child-error");
	const failed = wire.activity.agents.find(a => a.title === "Failing Child");
	assert(failed, "expected failing child agent record");
	assert.equal(failed.status, "failed");
	assert(typeof failed.error === "string" && /child-provider-error-marker/.test(failed.error),
		"expected failed PiAgent.error to carry diagnostic message, got: " + JSON.stringify(failed));
	c.evidence.push("failed subagent error persisted on PiAgent");
});
