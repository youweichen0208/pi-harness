/** Real composer → host → native Codemode → local OpenRouter image API. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { scrubHostEnv } from "./lib/test-env.mjs";
scrubHostEnv();
const [packagedExecutable, packagedRoot] = process.argv.slice(2).map(p => resolve(p));
assert.equal(Boolean(packagedExecutable), Boolean(packagedRoot), "Pass both packaged executable and resources/app");
const harnessOptions = packagedExecutable ? { executable: packagedExecutable, args: [join(packagedRoot, "dist/server/index.js")] } : {};
const root = mkdtempSync(join(tmpdir(), "pi-images-e2e-")), agent = join(root, "agent"); mkdirSync(agent);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGOYUHDgPwgzwBgAX7QK/QPmt8EAAAAASUVORK5CYII=";
const imageRequests = [], chatRequests = [], issued = new Set();
let delayedResponse;
const model = "google/gemini-2.5-flash-image";
const mock = createServer(async (req, res) => {
	try {
		if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [] })); return; }
		let raw = ""; for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		if (req.url === "/image") {
			imageRequests.push(body); res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ output: [{ type: "image", data: png, mimeType: "image/png" }], usage: { input: 10, output: 20, reasoning: 4, imageOutput: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: .005, output: .02, cacheRead: 0, cacheWrite: 0, total: .025 } } })); return;
		}
		if (body.stream === false) {
			imageRequests.push(body);
			if (body.messages?.[0]?.content?.[0]?.text === "failure") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "IMAGE_PROVIDER_FIXTURE_FAILURE", code: 400 } })); return; }
			if (body.messages?.[0]?.content?.[0]?.text === "cancel" || body.messages?.[0]?.content?.[0]?.text === "timeout") { delayedResponse = res; return; }
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ id: "image-fixture", choices: [{ finish_reason: "stop", message: { role: "assistant", content: "", images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }] } }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, completion_tokens_details: { reasoning_tokens: 4, image_tokens: 12 }, cost: .025 } })); return;
		}
		chatRequests.push(body);
		const lastUser = body.messages.filter(m => m.role === "user").at(-1);
		const text = typeof lastUser.content === "string" ? lastUser.content : lastUser.content.map(p => p.text ?? "").join("");
		const key = text.includes("Failure fixture") ? "failure" : text.includes("Timeout fixture") ? "timeout" : text.includes("Cancel fixture") ? "cancel" : text.includes("Radius fixture") ? "radius" : text.includes("Default fixture") ? "default" : "configured";
		const options = key === "default" ? "" : ', { aspectRatio: "16:9", size: "2K" }';
		const code = `${key === "timeout" ? '// @options: {"timeout_ms":1000}\n' : ""}const result = await models.generateImages({ provider: "${key === "radius" ? "radius" : "openrouter"}", id: "${key === "radius" ? "fixture-image" : model}" }, { input: [{ type: "text", text: "${key}" }] }${options}); if (result.stopReason === "error") throw new Error(result.errorMessage); for (const block of result.output) if (block.type === "image") image(block);`;
		const delta = issued.has(key) ? { content: "IMAGE_FIXTURE_DONE" } : { tool_calls: [{ index: 0, id: `image-${key}`, type: "function", function: { name: "codemode", arguments: JSON.stringify({ code }) } }] };
		issued.add(key);
		res.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = (delta, finish_reason) => `data: ${JSON.stringify({ id: "chat", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
		res.end(chunk(delta, null) + chunk({}, delta.tool_calls ? "tool_calls" : "stop") + "data: [DONE]\n\n");
	} catch (error) { res.destroy(error); }
});
const port = await listenIsolated(mock);
writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: {
	fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${port}`, apiKey: "fixture", models: [{ id: "chat", contextWindow: 32000, maxTokens: 4096 }] },
	openrouter: { baseUrl: `http://127.0.0.1:${port}`, apiKey: "fixture" },
} }));
writeFileSync(join(agent, "auth.json"), JSON.stringify({ openrouter: { type: "api_key", key: "fixture" }, radius: { type: "api_key", key: "fixture", gatewayConfig: { baseUrl: `http://127.0.0.1:${port}`, models: [], images: [{ id: "fixture-image", name: "Radius fixture", input: ["text"], output: ["image"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }] } } }));
writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "chat", retry: { enabled: false }, compaction: { enabled: false } }));
const { FileModelsStore } = await import(packagedRoot ? pathToFileURL(join(packagedRoot, "node_modules/@earendil-works/pi-coding-agent/dist/core/models-store.js")) : new URL("./core/models-store.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
await new FileModelsStore(join(agent, "models-store.json")).write("radius", { checkedAt: Date.now(), models: [{ type: "image", api: "pi-image", provider: "radius", id: "fixture-image", name: "Radius fixture", baseUrl: `http://127.0.0.1:${port}`, input: ["text"], output: ["image"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }] });
const temp = join(root, "tmp"); mkdirSync(temp);
const harnessEnv = { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: agent, TMPDIR: temp, ...(packagedRoot ? { ELECTRON_RUN_AS_NODE: "1", PI_WEB_PKG_ROOT: packagedRoot, NODE_PATH: "", NODE_OPTIONS: "" } : {}) };
let server = await startIsolatedHarness({ ...harnessOptions, env: harnessEnv });
const browser = await chromium.launch({ executablePath: CHROME_PATH });
try {
	const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
	await page.addInitScript(() => localStorage.setItem("pi-harness:lang", "en"));
	let ready, state, rejectNext = false;
	await page.routeWebSocket('**/ws', route => {
		const upstream = route.connectToServer();
		route.onMessage(raw => {
			const message = JSON.parse(String(raw));
			if (rejectNext && message.type === 'prompt') { rejectNext = false; route.send(JSON.stringify({ type: 'prompt_result', requestId: message.requestId, conversationId: message.conversationId, ok: false, receipt: 'rejected' })); return; }
			upstream.send(raw);
		});
		upstream.onMessage(raw => { const message = JSON.parse(String(raw)); if (message.type === 'snapshot') state = message.state; if (message.type === 'snapshot_delta' && state) state = { ...state, ...message.state }; route.send(raw); });
	});
	const loaded = new Promise(resolve => { ready = resolve; });
	page.on("websocket", ws => ws.on("framereceived", event => { const m = JSON.parse(String(event.payload)); if (m.type === "snapshot" && m.state.sessionId) ready(); }));
	await page.goto(`http://127.0.0.1:${server.port}`);
	await loaded;
	await page.waitForFunction(() => { const field = document.querySelector('.chat-prompt-field'); return field && !field.disabled; });
	for (const kind of ["configured", "default", "radius"]) {
		const configured = kind !== "default", index = ["configured", "default", "radius"].indexOf(kind);
		await page.getByRole("button", { name: "Generate image", exact: true }).click();
		const panel = page.locator('.image-request-popover');
		await panel.locator('select').selectOption(JSON.stringify(kind === "radius" ? ["radius", "fixture-image"] : ["openrouter", model]));
		await panel.locator('textarea').fill(kind === "radius" ? "Radius fixture" : configured ? "Configured fixture" : "Default fixture");
		if (configured) { await panel.getByRole('button', { name: '16:9', exact: true }).click(); await panel.getByRole('button', { name: '2K', exact: true }).click(); }
		await panel.getByRole('button', { name: 'Add to input', exact: true }).click();
		assert.equal(imageRequests.length, index, "adding settings does not execute");
		await page.locator('.chat-prompt-field').press('Enter');
		await page.getByText('IMAGE_FIXTURE_DONE', { exact: true }).nth(index).waitFor({ timeout: 30000 });
		assert.equal(imageRequests.length, index + 1);
		assert.equal(imageRequests.at(-1).model, kind === "radius" ? "fixture-image" : model);
		if (kind === "radius") { assert.equal(imageRequests.at(-1).options.aspectRatio, "16:9"); assert.equal(imageRequests.at(-1).options.size, "2K"); continue; }
		if (configured) assert.deepEqual(imageRequests.at(-1).image_config, { aspect_ratio: "16:9", image_size: "2K" });
		else assert(!Object.hasOwn(imageRequests.at(-1), "image_config"));
	}
	assert.equal(chatRequests.length, 6);
	const records = readFileSync(state.sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
	const toolResults = records.filter(entry => entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolName === 'codemode');
	assert.equal(toolResults.length, 3);
	for (const entry of toolResults) { assert(entry.message.usage.cost.total > 0); assert.equal(entry.message.usage.output, 20); }
	assert.equal(toolResults[2].message.usage.cost.total, .025);
	const nativeTotal = toolResults.reduce((total, entry) => total + entry.message.usage.cost.total, 0);
	for (let i = 0; i < 100 && Math.abs((state?.stats?.cost ?? 0) - nativeTotal) > 1e-9; i++) await page.waitForTimeout(20);
	assert(Math.abs(state.stats.cost - nativeTotal) < 1e-9, `session cost equals native image Usage sum: ${state.stats.cost} vs ${nativeTotal}`);
	console.log('Image native Usage', JSON.stringify(toolResults.map(entry => entry.message.usage)));
	console.log('PASS native image Usage persists and session cost equals native Usage sum, without reasoning/imageOutput double count');
	await page.reload();
	await page.getByText('IMAGE_FIXTURE_DONE', { exact: true }).nth(2).waitFor();
	assert.equal(imageRequests.length, 3, "refresh never regenerates");
	await page.waitForFunction(() => Array.from(document.querySelectorAll('.codemode-images img')).filter(img => img.naturalWidth > 0).length === 3);
	const serverPort = server.port;
	await server.stop();
	rmSync(temp, { recursive: true, force: true }); mkdirSync(temp);
	server = await startIsolatedHarness({ ...harnessOptions, env: harnessEnv, nextPort: () => serverPort });
	await page.reload();
	await page.getByText('IMAGE_FIXTURE_DONE', { exact: true }).nth(2).waitFor();
	await page.waitForFunction(() => Array.from(document.querySelectorAll('.codemode-images img')).filter(img => img.naturalWidth > 0).length === 3);
	assert.equal(imageRequests.length, 3, "restart and deletion of private temporary files never regenerate");
	await page.locator('.chat-prompt-field').fill("Cancel fixture");
	await page.locator('.chat-prompt-field').press('Enter');
	for (let i = 0; i < 500 && !delayedResponse; i++) await new Promise(resolve => setTimeout(resolve, 20));
	assert(delayedResponse, "image provider received the cancellable call");
	await page.locator('.btn.stop').click();
	await page.locator('.btn.stop').waitFor({ state: 'hidden', timeout: 30000 });
	// The fixture deliberately finishes after Stop, even if the client disconnected.
	delayedResponse.writeHead(200, { "content-type": "application/json" });
	delayedResponse.end(JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${png}` } }] } }] }));
	await page.locator('.chat-prompt-field').fill("Default fixture after cancellation");
	await page.locator('.chat-prompt-field').press('Enter');
	await page.getByText('IMAGE_FIXTURE_DONE', { exact: true }).nth(3).waitFor();
	assert.equal(imageRequests.length, 4, "late result cannot trigger regeneration");
	assert.equal(await page.locator('.codemode-images img').count(), 3, "late image does not replace the new task");
	await page.locator('.chat-prompt-field').fill("Timeout fixture");
	await page.locator('.chat-prompt-field').press('Enter');
	await page.getByText('IMAGE_FIXTURE_DONE', { exact: true }).nth(4).waitFor();
	assert.equal(imageRequests.length, 5, "explicit script deadline stops one real image request");
	assert.equal(await page.locator('.codemode-images img').count(), 3);
	const timeoutCard = page.locator('.codemode-card[data-tool-call-id="image-timeout"]');
	assert((await timeoutCard.getAttribute('class')).includes('err'));
	await timeoutCard.getByRole('tab', { name: 'Output', exact: true }).click();
	assert.match(await timeoutCard.innerText(), /timeout|timed out|deadline/i);
	await page.locator('.chat-prompt-field').fill("Failure fixture");
	await page.locator('.chat-prompt-field').press('Enter');
	await page.getByText('IMAGE_FIXTURE_DONE', { exact: true }).nth(5).waitFor();
	const failureCard = page.locator('.codemode-card[data-tool-call-id="image-failure"]');
	assert((await failureCard.getAttribute('class')).includes('err'));
	await failureCard.getByRole('tab', { name: 'Output', exact: true }).click();
	assert.match(await failureCard.innerText(), /IMAGE_PROVIDER_FIXTURE_FAILURE/);
	assert.equal(imageRequests.length, 6, "provider error is neither retried nor regenerated");
	assert.equal(await page.locator('.codemode-images img').count(), 3);
	await page.getByRole('button', { name: 'Generate image', exact: true }).click();
	const draftPanel = page.locator('.image-request-popover');
	await draftPanel.locator('select').selectOption(JSON.stringify(['openrouter', model]));
	await draftPanel.locator('textarea').fill('Retain this image request');
	await draftPanel.getByRole('button', { name: 'Add to input', exact: true }).click();
	await page.locator('input[type="file"]').first().setInputFiles({ name: 'reference.txt', mimeType: 'text/plain', buffer: Buffer.from('Image reference') });
	await page.locator('.attach-chip').waitFor();
	const preserved = await page.locator('.chat-prompt-field').inputValue(), callsBeforeReject = chatRequests.length;
	rejectNext = true;
	await page.locator('.chat-prompt-field').press('Enter');
	await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('pi-pending-prompt:')));
	assert.equal(rejectNext, false, 'rejection fixture received the real prompt');
	assert.equal(await page.locator('.chat-prompt-field').inputValue(), preserved);
	assert.equal(await page.locator('.attach-chip').count(), 1);
	assert.equal(chatRequests.length, callsBeforeReject);
	console.log('PASS rejected image request retains editable draft and reference attachment with zero model calls');
	console.log("PASS provider error remains an error, preserves completed images and makes exactly one request");
	console.log("PASS persisted images after private temp deletion/server restart, active Stop and late provider response isolation");
	console.log("PASS composer → native Codemode → actual OpenRouter parameters/default omission, Radius options, three successful calls plus Stop and explicit timeout");
} catch (error) { console.error("fixture counts", { chat: chatRequests.length, image: imageRequests.length }); throw error; } finally { await browser.close(); await server.stop(); mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); rmSync(root, { recursive: true, force: true }); }
