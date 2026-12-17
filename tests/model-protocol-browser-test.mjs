// Only the upstream is simulated. Save through the UI, let the locked OMP
// binary discover the model and require an assistant turn through that route.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openBrowser } from "./lib/omp-browser.mjs";
import { writeProfile } from "./lib/omp-profile.mjs";
import { openPanelShortcut, openWorkbenchView } from "./lib/workbench-navigation.mjs";

const routes = [
	["anthropic-messages", "/apps/anthropic", "/v1/messages"],
	["openai-completions", "/compatible-mode/v1", "/chat/completions"],
	["openai-responses", "/compatible-mode/v1", "/responses"],
];

function stream(res, api, model, text) {
	res.writeHead(200, { "content-type": "text/event-stream" });
	const event = (type, body) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...body }) + "\n\n");
	const usage = { input_tokens: 50, output_tokens: 10 };
	if (api === "anthropic-messages") {
		event("message_start", { message: { id: "msg_demo", type: "message", role: "assistant", model, content: [], usage } });
		event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
		event("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
		event("content_block_stop", { index: 0 });
		event("message_delta", { delta: { stop_reason: "end_turn" }, usage });
		event("message_stop", {});
	} else if (api === "openai-completions") {
		for (const [delta, finish_reason] of [[{ role: "assistant", content: text }, null], [{}, "stop"]]) {
			res.write("data: " + JSON.stringify({ id: "chatcmpl-demo", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
		}
		res.write("data: [DONE]\n\n");
	} else {
		const item = { type: "message", id: "msg_demo", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
		event("response.created", { response: { id: "resp_demo", model } });
		event("response.output_item.added", { output_index: 0, item: { ...item, content: [] } });
		event("response.content_part.added", { output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
		event("response.output_text.delta", { output_index: 0, content_index: 0, delta: text });
		event("response.output_item.done", { output_index: 0, item });
		event("response.completed", { response: { id: "resp_demo", status: "completed", model, output: [item], usage: { ...usage, total_tokens: 60 } } });
	}
	res.end();
}

for (const [api, base, suffix] of routes) {
	const name = "bailian-" + api, model = "qwen3.6-plus", other = "team-coder", key = "offline-" + randomUUID();
	const proof = "Fixture reply " + randomUUID(), prompt = "Echo the local reply " + randomUUID();
	const root = await mkdtemp(join(tmpdir(), "pi-protocol-"));
	let harness, browser;
	const requests = [];
	const upstream = createServer(async (req, res) => {
		if (req.method !== "POST") { res.writeHead(404); res.end(); return; }
		let raw = "";
		for await (const part of req) raw += part;
		const body = JSON.parse(raw);
		const authorized = req.headers.authorization === "Bearer " + key || api === "anthropic-messages" && req.headers["x-api-key"] === key;
		const userInput = body[api === "openai-responses" ? "input" : "messages"];
		const { pathname, search } = new URL(req.url, 'http://127.0.0.1');
		requests.push({ path: pathname, query: search, model: body.model, authorized, streamed: body.stream, prompt: !!JSON.stringify(userInput)?.includes(prompt) });
		if (!authorized) { res.writeHead(401).end(JSON.stringify({ error: { message: key } })); return; }
		stream(res, api, body.model, proof);
	});
	try {
		const port = await listenIsolated(upstream);
		const cwd = join(root, "project");
		await mkdir(cwd);
		writeProfile(join(root, "home"), { providers: {} });
		harness = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: join(root, "data"), PI_WEB_OMP_HOME: join(root, "home") } });
		browser = await openBrowser("http://127.0.0.1:" + harness.port, { timeout: 30000 });
		const { page, wire } = browser;
		await wire.wait(() => wire.state?.omp?.needsModel, "first launch without credentials", 45000);
		const form = page.locator(".omp-provider-form");
		await form.locator(`input[name=api][value="${api}"]`).check();
		await form.locator('[data-preset="bailian"]').click();
		assert.equal(await form.locator("input[name=url]").inputValue(), "https://dashscope.aliyuncs.com" + base);
		assert.equal(await form.locator("input[name=modelId]").inputValue(), model);
		await form.locator("input[name=provider]").fill(name);
		await form.locator("input[name=url]").fill(`http://127.0.0.1:${port}${base}`);
		assert((await form.locator(".model-route").textContent()).endsWith(base + suffix));
		await form.locator("input[name=key]").fill(key);
		await form.getByRole("button", { name: "Add model" }).click();
		const ids = form.locator("input[name=modelId]");
		assert(await ids.nth(1).evaluate(el => el === document.activeElement));
		await ids.nth(1).fill(other);
		assert.equal(await form.locator("input[name=key]").inputValue(), key);
		assert.equal(requests.length, 0, "editing and pasting must not contact the provider");
		const draft = form.locator(".model-id-entry").nth(1);
		await draft.locator(".model-test-button").click();
		await draft.locator('.model-test-result[data-state="ok"]', { hasText: /Connected .*\d+ ms/ }).waitFor();
		const probe = { path: base + suffix, query: "", model: other, authorized: true, streamed: true, prompt: false };
		assert.deepEqual(requests, [probe]);
		assert(wire.state.omp.needsModel);
		assert(!wire.sent.some(m => m.type === "omp_configure_model" || m.type === "prompt"));
		await form.locator("input[name=key]").fill("wrong-key");
		assert.equal(await draft.locator(".model-test-result").count(), 0, "key changes invalidate the previous check");
		await draft.locator(".model-test-button").click();
		await draft.locator('.model-test-result[data-state="auth"]', { hasText: "HTTP 401" }).waitFor();
		assert.deepEqual(requests[1], { ...probe, authorized: false });
		assert(!(await page.locator("body").innerText()).includes(key), "never display a provider error body");
		await form.locator("input[name=key]").fill(key);
		await form.locator("button[type=submit]").click();
		await wire.wait(() => wire.events.some(m => m.type === "models" && [model, other].every(id =>
			m.models.some(v => v.id === name + "/" + id))), "both models available from one save");
		await wire.ready();
		await form.waitFor({ state: "detached" });
		const saves = wire.sent.filter(m => m.type === "omp_configure_model");
		assert.equal(saves.length, 1);
		assert.equal(saves[0].profile, "all");
		assert.deepEqual(saves[0].modelIds, [model, other]);
		assert.equal(wire.state.model.provider, name);
		const first = wire.state.model.id;
		const second = first === model ? other : model;
		assert([model, other].includes(first));
		assert.equal(requests.length, 2, "saving alone must not send another request");
		await openPanelShortcut(page, "models");
		const saved = form.locator(`[data-model="${name}/${second}"]`);
		await saved.locator(".model-test-button").click();
		await saved.locator('.model-test-result[data-state="ok"]').waitFor();
		assert.deepEqual(requests[2], { ...probe, model: second });
		assert.equal(wire.sent.findLast(m => m.type === "omp_test_model").connection, undefined);
		assert.equal(wire.state.model.id, first, "a check does not switch the model");
		assert(!wire.sent.some(m => m.type === "prompt" || m.type === "set_model"));
		await page.keyboard.press("Escape");
		await form.waitFor({ state: "detached" });
		assert.equal(await wire.turn(prompt, { browser }), proof);
		await browser.answerVisible(proof);
		const expected = { path: base + suffix, query: api === "anthropic-messages" ? "?beta=true" : "", model: first, authorized: true, streamed: true, prompt: true };
		assert.deepEqual(requests.find(item => item.prompt), expected);
		await page.locator(".main-composer .chip-model").click();
		await page.locator(".dd-model-name", { hasText: second }).first().click();
		await wire.wait(() => wire.state.model?.id === second, "switch to the other model");
		assert.equal(await wire.turn(prompt + " again", { browser }), proof);
		assert.deepEqual(requests.filter(item => item.prompt), [expected, { ...expected, model: second }]);
		const previous = requests.length;
		await openWorkbenchView(page, "playground");
		await page.locator("#pg-chat-tab").click();
		await page.locator(".pg-chat .chip-model", { hasText: second }).waitFor();
		await page.locator(".pg-chat .chip-model").click();
		await page.locator(`.pg-chat .assistant-models [title="${name} / ${first}"]`).click();
		await page.locator(".pg-chat .chip-model", { hasText: first }).waitFor();
		assert.equal(wire.state.model.id, second, "Playground selection leaves Chat unchanged");
		assert.equal(requests.length, previous, "opening the assistant must not send the code");
		await page.locator("#pg-chat-input").fill(prompt);
		await page.locator(".pg-chat .btn.send").click();
		await page.locator(".pg-chat .msg-assistant").filter({ hasText: proof }).waitFor();
		assert.deepEqual(requests.slice(previous).filter(item => item.prompt), [requests.find(item => item.prompt)],
			"Playground uses the same API, model and credential as Chat");
		assert(!JSON.stringify(wire.events).includes(key) && !harness.logs.includes(key), "the credential stays private");
		console.log("PASS Chat + Playground · " + api + " · " + base + suffix + " · authenticated local streams and rendered answers");
	} finally {
		await browser?.close();
		await harness?.stop();
		upstream.closeAllConnections();
		await new Promise(resolve => upstream.close(resolve));
		await rm(root, { recursive: true, force: true, maxRetries: 5 });
	}
}
