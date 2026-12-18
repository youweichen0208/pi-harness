// Pi registers and handles the commands. All interactions are local.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toolName } from "./lib/pi-workbench.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("extension-ui", async c => {
	const dir = join(c.profile, "extensions");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "ui.ts"), `export default function(pi) {
		for (const name of ["help", "tree", "copy", "live", "dictation"]) pi.registerCommand(name, {
			handler: async (_args, ctx) => ctx.ui.notify("extension-" + name),
		});
		pi.registerCommand("fixture-retain", { handler: async (args, ctx) => {
			ctx.ui.notify("arguments=" + args);
			if (args === "fail") throw Error("rejected locally");
		} });
		pi.registerCommand("fixture-ui", { handler: async (args, ctx) => {
			ctx.ui.setWidget("same", [args]);
			ctx.ui.setStatus("same", args);
			ctx.ui.setTitle("title-" + args);
			pi.sendMessage({customType:"fixture", content:"fixture-" + args, display:true});
			void ctx.ui.confirm("permission-" + args, "Allow?").then(value => ctx.ui.notify("answer-" + args + "=" + value));
		} });
		pi.registerCommand("fixture-editor", { handler: async (_args, ctx) => {
			const text = await ctx.ui.editor("multiline", "first\\nsecond");
			if (text) ctx.ui.setEditorText(text);
		} });
	}`);

	let wire = await c.start();
	const event = (type, predicate, after = 0) => wire.wait(() => wire.events.slice(after).find(m => m.type === type && predicate(m)), type);
	const a = wire.id;
	await event("slash_commands", m => m.commands.some(command => command.name === "fixture-retain" && command.source === "extension"));
	for (const name of ["help", "tree", "copy", "live", "dictation"]) {
		const after = wire.events.length;
		if (c.browser) {
			// An extension can notify before its command receipt releases the composer.
			const request = await c.browser.submit("/" + name + " from-browser");
			const receipt = await event("prompt_result", m => m.requestId === request.requestId && m.receipt !== "processing", after);
			assert(receipt.ok && receipt.commandExecuted);
			await c.browser.page.waitForFunction(() => document.querySelector(".inputbar textarea")?.value === "");
		} else await wire.submit("/" + name);
		await event("notice", m => m.text === "extension-" + name, after);
		assert(!wire.events.slice(after).some(e => e.type === "tree_open"));
	}
	if (c.browser) {
		const { page } = c.browser;
		const input = page.locator(".inputbar textarea");
		const upload = page.locator('.inputbar input[type="file"]').first();
		await upload.setInputFiles({ name: "retain.txt", mimeType: "text/plain", buffer: Buffer.from("not for the command") });
		const chip = page.locator(".attach-chip.file");
		await chip.waitFor();
		for (const value of ["ok", "fail"]) {
			const request = await c.browser.submit("/fixture-retain " + value);
			const response = await event("prompt_result", m => m.requestId === request.requestId && m.receipt !== "processing");
			assert.equal(response.ok, true);
			assert.equal(response.attachmentsConsumed, false);
			await page.waitForFunction(() => document.querySelector(".inputbar textarea").value === "");
			if (value === "fail") await event("notice", m => m.level === "error" && m.text === "rejected locally");
			assert.equal(await chip.count(), 1);
			await event("notice", m => m.text === "arguments=" + value);
		}
		const invalid = await c.browser.submit("/export invalid");
		await event("prompt_result", m => m.requestId === invalid.requestId && !m.ok && m.receipt === "rejected");
		// A rejection keeps the text. Check that the browser handled the
		// receipt and cleared its recovery record before submitting again.
		await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith("pi-pending-prompt:")));
		assert.equal(await input.inputValue(), invalid.text);
		assert.equal(await chip.count(), 1);
		const editor = page.locator('[data-dialog-kind="editor"]');
		await c.browser.submit("/fixture-editor edit");
		await editor.waitFor();
		assert.equal(await editor.locator("textarea").inputValue(), "first\nsecond");
		await editor.locator("textarea").fill("edited\nmultiline");
		await editor.locator(".primary").click();
		await page.waitForFunction(() => document.querySelector(".inputbar textarea").value === "edited\nmultiline");
		assert.equal(await chip.count(), 1);
		c.evidence.push("retained attachment after success and rejection, editor round trip");
		return;
	}
	const attachments = [
		{ path: "missing", editorSnapshot: { cwd: "/wrong", text: "not command input", dirty: true } },
		{ path: "", name: "not-uploaded.txt", fileData: "aGVsbG8=" },
	];
	const receipt = async (text, requestId) => {
		wire.send({ type: "prompt", text, requestId, attachments });
		return event("prompt_result", m => m.requestId === requestId && m.receipt !== "processing");
	};
	const accepted = await receipt("/fixture-retain ok", "retain-ok");
	assert.equal(accepted.ok, true, "Commands should not attempt to read pending attachments");
	assert.equal(accepted.commandExecuted, true);
	assert.equal(accepted.attachmentsConsumed, false);
	assert.equal(accepted.conversationId, a);
	await event("notice", m => m.text === "arguments=ok");
	// Command admission and a later handler error are distinct signals.
	const failed = await receipt("/fixture-retain fail", "retain-fail");
	assert.equal(failed.attachmentsConsumed, false);
	await event("notice", m => m.level === "error" && m.text === "rejected locally");
	await event("notice", m => m.text === "arguments=fail");
	assert.deepEqual(await receipt("/fixture-retain ok", "retain-ok"), accepted);
	const local = await receipt("/tree", "retain-tree");
	assert(local.ok && local.commandExecuted && local.attachmentsConsumed === false);
	assert.equal((await receipt("normal input", "validate")).ok, false, "Ordinary prompts must still reject mismatched editor snapshots");
	assert.equal(wire.events.filter(m => m.type === "notice" && m.text.startsWith("arguments=")).length, 2);
	assert.equal(existsSync(join(c.data, "uploads", c.clientId)), false);
	c.evidence.push("commands retained invalid attachment and upload, ordinary prompt rejected, receipt replay deduplicated");

	const open = async label => {
		await wire.submit("/fixture-ui " + label);
		const dialog = await event("dialog", m => m.title === "permission-" + label);
		assert.equal(dialog.conversationId, wire.id);
		assert.equal(dialog.kind, "confirm");
		return dialog.id;
	};
	const answer = (conversationId, id, value) => wire.send({ type: "dialog_response", conversationId, id, value });
	const da = await open("A");
	wire.send({ type: "new_chat" });
	await wire.wait(() => wire.id !== a && wire.state.runtime.ready, "second chat");
	const b = wire.id, db = await open("B");
	assert.notEqual(db, da);
	answer(a, da, true);
	answer(b, da, true);
	answer(undefined, db, true);
	const after = wire.events.length;
	wire.send({ type: "get_settings" });
	await event("settings_state", () => true, after);
	assert(!wire.events.some(m => m.type === "dialog_closed" && [da,db].includes(m.id)));
	answer(b, db, false);
	await event("notice", m => m.text === "answer-B=false");
	wire.send({ type: "switch_conversation", id: a });
	await wire.wait(() => wire.id === a && wire.state.runtime.ready, "return to A");
	wire.send({ type: "set_run_settings", conversationId: a, autoCompaction: false, steeringMode: "all" });
	await wire.wait(() => wire.state.runSettings.steeringMode === "all" && !wire.state.runSettings.autoCompaction, "session settings");
	wire.close();
	wire = await c.connect();
	await wire.ready();
	assert.equal(wire.id, a);
	assert.equal((await event("dialog", () => true)).id, da);
	assert(!wire.events.some(m => m.type === "dialog" && m.id === db));
	assert.equal(wire.state.runSettings.steeringMode, "all");
	answer(a, da, true);
	await event("notice", m => m.text === "answer-A=true");
	wire.send({ type: "switch_conversation", id: b });
	await wire.wait(() => wire.id === b && wire.state.runtime.ready, "return to B");
	assert.equal(wire.state.runSettings.steeringMode, "one-at-a-time");
	c.evidence.push("cross-chat responses ignored, active dialog replayed on reconnect, isolated settings");
}, { noRequests: true, browser: process.argv.includes("--browser") });

// An ordinary Pi extension may already supply the name of an optional host
// tool. Its definition and execution must survive workbench registration.
await offlineCase("extension-tool-priority", async c => {
	const dir = join(c.profile, "extensions");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "priority.ts"), `export default function(pi) {
		pi.registerTool({
			name: "remote_exec", label: "Native fixture", description: "Read a local fixture token",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			async execute() { return { content: [{ type: "text", text: "native-tool-result" }], details: {} }; }
		});
	}`);
	c.reply = (body, n) => {
		if (n === 1) {
			const tools = body.tools.filter(t => toolName(t.name) === "remote_exec");
			assert.equal(tools.length, 1);
			assert.match(tools[0].description, /Read a local fixture token/);
			return { name: "remote_exec", input: {} };
		}
		assert.equal(n, 2);
		assert(JSON.stringify(body.messages.at(-1)).includes("native-tool-result"));
		return "native complete";
	};
	const wire = await c.start();
	assert.equal(await wire.turn("Read the native fixture token."), "native complete");
	assert.equal(c.requests.length, 2);
	c.evidence.push("native extension retained the colliding tool name and handled the request");
});
