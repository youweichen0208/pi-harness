// Chat, SSH and Playground share the Pi model catalog. Exercise the settings entry
// points with a private profile and no inference request.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openBrowser } from "./lib/pi-browser.mjs";
import { startMockSsh } from "./lib/mock-ssh.mjs";
import { openPanelShortcut, openRuntimeSettings, openWorkbenchView, workspaceFixture } from "./lib/workbench-navigation.mjs";

const root = await mkdtemp(join(tmpdir(), "pi-model-settings-"));
const cwd = join(root, "project"), data = join(root, "data");
const secret = randomUUID();
let harness, browser;
try {
	await mkdir(cwd);
	harness = await startIsolatedHarness({ env: { ...workspaceFixture(data, [cwd]) } });
	browser = await openBrowser("http://127.0.0.1:" + harness.port, { timeout: 30000 });
	const { page, wire } = browser;
	await page.locator(".unified-nav .nav-settings").waitFor();
	const form = page.locator(".pi-provider-form");
	const key = form.locator("input[name=key]"), catalog = form.locator(".model-catalog");
	const sharedSettings = async () => {
		await catalog.waitFor();
		assert.equal(await form.locator("select[name=profile]").count(), 0);
		assert(await page.locator(".model-sharing").isVisible());
	};
	const address = form.locator("input[name=url]"), provider = form.locator("input[name=provider]");
	const save = form.locator("button[type=submit]");
	const close = async () => {
		await page.keyboard.press("Escape");
		await form.waitFor({ state: "detached" });
	};
	await openPanelShortcut(page, "models");
	await sharedSettings();
	// Reading an existing models.json catalog may finish before the session opens.
	// Allow typing while it starts, but don't submit to a busy worker.
	assert(await form.evaluate(el => !el.textContent.includes("Loading session") ||
		el.querySelector("button[type=submit]").disabled && !el.querySelector("input[name=provider]").disabled));
	await wire.ready("unused");
	await form.locator("button[type=submit]:enabled").waitFor();
	await form.locator('[data-preset=bailian]').click();
	for (const change of [
		() => form.locator('input[value=openai-completions]').check(),
		() => form.locator('[data-preset=official]').click(),
		() => provider.fill("local"),
		() => address.fill("http://127.0.0.1:1/v1/messages"),
	]) {
		await key.fill(secret);
		await form.locator(".model-key button").click();
		assert.equal(await key.getAttribute("type"), "text");
		await change();
		assert.equal(await key.inputValue(), "");
		assert.equal(await key.getAttribute("type"), "password");
	}
	await form.locator("input[name=modelId]").fill("example");
	await save.click();
	assert.equal(await address.getAttribute("aria-invalid"), "true");
	assert.equal(await form.locator(".model-route").count(), 0);
	assert(!wire.sent.some(m => m.type === "pi_configure_model"));
	await close();

	await openWorkbenchView(page, "nodes");
	await openPanelShortcut(page, "models");
	await sharedSettings();
	await close();
	const mock = await startMockSsh(process.cwd());
	try {
		page.once("dialog", dialog => dialog.message().includes(mock.fingerprint) ? dialog.accept() : dialog.dismiss());
		await page.locator(".node-sidebar header button").click();
		await page.locator(".node-entry-options").getByRole("button", { name: /^SSH/ }).click();
		const connection = page.locator(".node-ssh-modal");
		for (const [name, value] of [["Name", "Loopback"], ["Address", "127.0.0.1"], ["Port", String(mock.port)], ["Username", "tester"]]) {
			await connection.getByLabel(name, { exact: true }).fill(value);
		}
		await connection.locator("input[type=password]").fill("secret123");
		await connection.getByRole("button", { name: "Connect and save" }).click();
		const agent = () => wire.events.findLast(m => m.type === "node_event" && m.event === "agent_state")?.data.agent;
		await wire.wait(() => agent()?.phase === "ready" && agent().model?.id === "unused", "SSH starts on the shared fixture model");
		const agentId = agent().id;
		const actions = page.locator(".node-agent > header .dropdown > button");
		const newSession = page.locator(".node-agent > header .dd-item").first();
		await actions.click();
		assert(await newSession.isEnabled(), "the shared model is available in a new SSH session");
		await page.keyboard.press("Escape");
		const draft = page.locator(".node-agent-input textarea");
		await draft.fill("Draft for this SSH connection");
		assert(await page.locator(".node-agent-input button[type=submit]").isEnabled());
		await page.locator(".node-agent-input .chip-model").click();
		await page.locator(".node-agent-input .assistant-model-setup").click();
		await sharedSettings();
		await provider.fill("local");
		await form.locator("input[name=modelId]").fill("ssh-local");
		await address.fill("http://127.0.0.1:1/apps/anthropic");
		await key.fill(secret);
		await save.click();
		await form.locator(".model-feedback[role=status]", { hasText: "ssh-local" }).waitFor();
		await close();
		await wire.wait(() => agent()?.models.some(m => m.id === "ssh-local"), "SSH sees the saved model");
		assert.equal(agent().model.id, "unused", "saving alone preserves SSH selection");
		await page.locator(".node-agent-input .chip-model").click();
		await page.locator('.node-agent-input .assistant-models [title="local / ssh-local"]').click();
		await page.locator(".node-agent-input .chip-model", { hasText: "ssh-local" }).waitFor({ timeout: 30000 });
		assert.equal(agent().id, agentId, "the original SSH agent must remain bound to the connection");
		assert.equal(wire.sent.filter(m => m.type === "node_request" && m.action === "agent_start" && m.conversationId === agentId).length, 0, "no restart request for an agent with an existing model");
		assert.equal(await draft.inputValue(), "Draft for this SSH connection");
		assert(await page.locator(".node-agent-input button[type=submit]").isEnabled());
		await actions.click();
		assert(await newSession.isEnabled());
		await page.keyboard.press("Escape");
		const sessionId = agent().sessionId;
		await openPanelShortcut(page, "models");
		await catalog.locator('[data-model="local/ssh-local"] button.model-catalog-name').click();
		await form.locator("input[name=modelId]").fill("ssh-added");
		await save.click();
		await form.locator(".model-feedback[role=status]", { hasText: "ssh-added" }).waitFor();
		await wire.wait(() => agent()?.phase === "ready" && agent().models.some(m => m.id === "ssh-added"), "live SSH model refresh");
		assert.equal(agent().id, agentId);
		assert.equal(agent().sessionId, sessionId);
		assert.equal(agent().model.id, "ssh-local", "saving another model keeps the SSH selection");
		await close();
		assert.equal(await draft.inputValue(), "Draft for this SSH connection");
		assert(!wire.sent.some(m => m.type === "node_request" && m.action === "agent_prompt"));
		assert.equal(wire.state.model.id, "unused");
	} finally {
		mock.close();
	}
	await openWorkbenchView(page, "playground");
	await page.locator("#pg-chat-tab").click();
	const pgInput = page.locator("#pg-chat-input");
	const pgPicker = page.locator(".pg-chat .input-tools .dropdown > button").first();
	const pgModel = page.locator(".pg-chat .chip-model");
	await pgModel.filter({ hasText: "Unused" }).waitFor({ timeout: 30000 });
	assert.equal(await page.locator(".pg-model-help").count(), 0);
	const border = () => page.locator(".pg-chat .inputbox").evaluate(el => getComputedStyle(el).borderColor);
	await pgInput.blur();
	const idleBorder = await border();
	await pgInput.fill("Keep this unsent draft");
	assert.equal(await border(), idleBorder);
	assert(await page.locator(".pg-chat .btn.send").isEnabled());
	await pgPicker.click();
	await page.locator(".pg-chat .assistant-model-setup").click();
	await sharedSettings();
	// The model saved from SSH is already listed, with no second API key.
	await catalog.locator('[data-model="local/ssh-local"] .model-catalog-name').click();
	assert.equal(await address.inputValue(), "http://127.0.0.1:1/apps/anthropic");
	assert.equal(await key.inputValue(), "");
	await provider.fill("local");
	await form.locator("input[name=modelId]").fill("pg-local");
	await address.fill("http://127.0.0.1:1/apps/anthropic/v1/messages");
	await key.fill(secret);
	await save.click();
	await form.locator(".model-feedback[role=status]", { hasText: "pg-local" }).waitFor();
	assert.equal(await key.inputValue(), "");
	assert.equal(await address.inputValue(), "http://127.0.0.1:1/apps/anthropic");
	await form.getByRole("button", { name: "Use in Playground" }).click();
	await page.locator(".pg-chat .chip-model", { hasText: "pg-local" }).waitFor({ timeout: 30000 });
	assert.equal(await page.locator("#pg-chat-input").inputValue(), "Keep this unsent draft");
	assert.equal(wire.state.model.id, "unused");
	await pgPicker.click();
	await page.locator('.pg-chat .assistant-models [title="fixture / unused"]').click();
	await pgModel.filter({ hasText: "Unused" }).waitFor();
	assert.equal(await pgInput.inputValue(), "Keep this unsent draft");
	await openWorkbenchView(page, "chat");
	await openRuntimeSettings(page);
	await page.locator(".runtime-model-link").click();
	await sharedSettings();
	const existing = catalog.locator('[aria-label="fixture"]');
	await catalog.locator('[data-model="local/pg-local"] button.model-catalog-name').waitFor();
	assert.equal(await provider.inputValue(), "", "the list is visible before entering an ID");
	assert.deepEqual(await existing.locator("li bdi").allTextContents(), ["unused"]);
	const search = catalog.getByRole("searchbox");
	await search.fill("PG-LoCal");
	await search.press("Enter");
	assert.deepEqual(await catalog.locator("li bdi").allTextContents(), ["pg-local"]);
	await search.fill("fixture");
	await existing.locator("button.model-catalog-name").click();
	assert.equal(await provider.inputValue(), "fixture");
	assert.equal(await address.inputValue(), "http://127.0.0.1:1/v1");
	assert.equal(await key.inputValue(), "");
	assert(await form.locator("input[value=openai-completions]").isChecked());
	const ids = form.locator("input[name=modelId]");
	await ids.fill("extra");
	await ids.press("Enter");
	await ids.nth(1).fill("remove-me");
	await form.getByRole("button", { name: "Remove row 2" }).click();
	assert.equal(await ids.count(), 1);
	await ids.press("Enter");
	await ids.nth(1).evaluate(input => {
		const clipboardData = new DataTransfer();
		clipboardData.setData("text/plain", "second\r\nextra，third, second");
		input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
	});
	assert.deepEqual(await ids.evaluateAll(els => els.map(el => el.value)), ["extra", "second", "third"]);
	await address.fill("http://127.0.0.1:1/v1/chat/completions/");
	const previous = wire.sent.length;
	await ids.last().fill("x".repeat(241));
	await save.click();
	assert.equal(await ids.last().getAttribute("aria-invalid"), "true");
	assert(!wire.sent.slice(previous).some(m => m.type === "pi_configure_model"));
	await ids.last().fill("third");
	await save.click();
	await form.locator(".model-feedback[role=status]", { hasText: "Saved 3 models" }).waitFor();
	const batch = wire.sent.slice(previous).filter(m => m.type === "pi_configure_model");
	assert.equal(batch.length, 1);
	assert.deepEqual(batch[0].modelIds, ["extra", "second", "third"]);
	assert.equal(batch[0].apiKey, undefined, "one provider key is reused for the whole batch");
	assert.deepEqual((await existing.locator("li bdi").allTextContents()).sort(), ["extra", "second", "third", "unused"]);
	await form.getByRole("combobox", { name: "Choose a saved model" }).selectOption("second");
	assert.equal(wire.state.model.id, "unused");
	await form.locator(".model-feedback button").click();
	await wire.wait(() => wire.state.model?.id === "second", "switch to the registered model");
	await openWorkbenchView(page, "playground");
	await page.locator("#pg-chat-tab").click();
	await pgModel.filter({ hasText: "Unused" }).waitFor();
	await pgPicker.click();
	await page.locator('.pg-chat .assistant-models [title="fixture / second"]').click();
	await pgModel.filter({ hasText: "second" }).waitFor();
	assert.equal(await pgInput.inputValue(), "Keep this unsent draft");
	await pgPicker.click();
	await page.locator(".pg-chat .assistant-model-setup").click();
	await sharedSettings();
	await provider.fill("fixture");
	await form.locator("input[value=openai-completions]").check();
	await form.locator("input[name=modelId]").fill("shared-third");
	await address.fill("http://127.0.0.1:1/v1/chat/completions/");
	await save.click();
	await form.getByRole("button", { name: "Use in Playground" }).click();
	await pgModel.filter({ hasText: "shared-third" }).waitFor();
	assert.equal(wire.state.model.id, "second", "the Playground shortcut must not switch Chat");
	assert.equal(await pgInput.inputValue(), "Keep this unsent draft");
	assert(wire.sent.filter(m => m.type === "pi_configure_model").every(m => m.profile === "all"));
	assert(!wire.sent.some(m => m.type === "pi_test_model" || m.type === "prompt" || m.type === "playground_chat" && m.action === "send"));
	assert(!JSON.stringify(wire.events).includes(secret) && !harness.logs.includes(secret));
	console.log("PASS model setup: settings, credential isolation, shared list, SSH and Playground activation, chat selection");
} finally {
	await browser?.close();
	await harness?.stop();
	await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
