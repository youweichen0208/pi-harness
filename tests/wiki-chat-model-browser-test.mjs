/** Open the knowledge library through Chat with only the pinned local model fixture. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { parse } from "yaml";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { localModel } from "./lib/omp-model-fixture.mjs";
import { requestToolNames, toolName } from "./lib/omp-workbench.mjs";
import { profileEnv, writeProfile } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
import { cachedOmp, removeOmpFixture } from "./lib/remove-omp-fixture.mjs";

const chatKey = randomUUID(), wikiKey = randomUUID(), customHeader = randomUUID();
const fixture = {
	name: "wiki-model", requests: [],
	observeRequest(body, headers) {
		const key = headers["x-api-key"] ?? headers.authorization?.replace(/^Bearer /, "");
		this.requests.push({ model: body.model, tools: requestToolNames(body).map(toolName).sort(),
			source: key === chatKey && headers["x-test-header"] === customHeader ? "chat" : key === wikiKey && !headers["x-test-header"] ? "wiki" : "unknown" });
	},
	reply() { return "Document check complete."; },
};
const provider = await localModel(() => fixture);
const catalog = (apiKey, ...ids) => ({ providers: { fixture: {
	api: "anthropic-messages", baseUrl: provider.baseUrl, apiKey,
	...(apiKey === chatKey && { headers: { "x-test-header": customHeader } }),
	models: ids.map(id => ({ id, name: id, reasoning: false, input: ["text"], contextWindow: 65536, maxTokens: 4096 })),
} } });
const root = await mkdtemp(join(tmpdir(), "pi-wiki-model-"));
const cwd = join(root, "library"), data = join(root, "data");
const wikiHome = join(data, "omp", "profiles", "wiki");
const env = profileEnv(data, { models: catalog(chatKey, "first-model", "selected-model") });
const chatFile = join(env.PI_WEB_OMP_HOME, ".omp", "agent", "models.yml");
const wikiFile = join(wikiHome, ".omp", "agent", "models.yml");
const secrets = [chatKey, wikiKey, customHeader];
const includesKey = text => secrets.some(key => text.includes(key));
let browser, harness;
try {
	await mkdir(cwd);
	await writeFile(join(cwd, "note.md"), "# Reading\n\nA test document.\n");
	const original = await readFile(chatFile, "utf8");
	harness = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: cwd } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
	context.setDefaultTimeout(30000);
	await context.addInitScript(() => {
		if (location.protocol !== "http:") return;
		localStorage.setItem("pi-harness:lang", "zh");
		localStorage.setItem("pi-wiki-assistant-docked", "true");
	});
	const errors = [];
	let exposed = false, setupShown = false;
	context.on("page", page => {
		page.on("pageerror", error => errors.push(error.message));
		page.on("websocket", socket => {
			socket.on("framereceived", ({ payload }) => { exposed ||= includesKey(String(payload)); });
		});
	});
	await context.exposeFunction("reportUnexpectedSetup", () => { setupShown = true; });
	await context.addInitScript(() => {
		if (!new URLSearchParams(location.search).has("wiki-window")) return;
		new MutationObserver(() => {
			if (document.querySelector(".setup-modal")) window.reportUnexpectedSetup();
		}).observe(document, { subtree: true, childList: true });
	});
	const origin = "http://127.0.0.1:" + harness.port;
	// Even when neither entry has a model, opening and editing a document
	// must not require onboarding. Only an explicit request opens settings.
	await writeFile(chatFile, "providers: {}\n");
	await writeFile(join(cwd, "offline.md"), "# Offline\n\nEditable paragraph.\n");
	const offline = await context.newPage();
	await offline.goto(origin + "/?" + new URLSearchParams({ "wiki-window": "1", cwd, doc: "offline.md", client: randomUUID() }));
	await offline.locator(".wiki-prose .fp-rich-document").waitFor();
	const ask = offline.locator(".wiki-ask-toggle");
	if (await ask.getAttribute("aria-expanded") !== "true") await ask.click();
	await offline.locator(".wiki-model-warning").waitFor();
	assert(!setupShown && !await offline.locator(".setup-modal").isVisible());
	await offline.locator(".wiki-prose .fp-rich-document p").first().click();
	await offline.keyboard.insertText("Offline edit");
	await offline.locator(".wiki-save-status.saved").waitFor();
	assert((await readFile(join(cwd, "offline.md"), "utf8")).includes("Offline edit"));
	const draft = offline.locator(".wiki-assistant .inputbar textarea");
	await draft.fill("Keep this question");
	await draft.press("Enter");
	await offline.locator(".setup-modal .modal-head button").click();
	assert.equal(await draft.inputValue(), "Keep this question");
	assert(await offline.locator(".wiki-prose .fp-rich-document").isVisible());
	assert.equal(fixture.requests.length, 0);
	await offline.close();
	setupShown = false;
	await writeFile(chatFile, original);
	const chat = await context.newPage();
	await chat.goto(origin);
	const active = chat.locator(".inputbar .chip-model:visible");
	await active.filter({ hasText: "first-model" }).waitFor();
	await active.click();
	await chat.locator(".dd-menu-model .dd-item").filter({ hasText: "selected-model" }).first().click();
	await active.filter({ hasText: "selected-model" }).waitFor();
	const otherChat = await context.newPage();
	await otherChat.goto(origin);
	const otherModel = otherChat.locator(".inputbar .chip-model:visible");
	await otherModel.filter({ hasText: /first-model|selected-model/ }).waitFor();
	if (await otherModel.innerText() !== "first-model") {
		await otherModel.click();
		await otherChat.locator(".dd-menu-model .dd-item").filter({ hasText: "first-model" }).first().click();
		await otherModel.filter({ hasText: "first-model" }).waitFor();
	}
	assert.equal(await active.innerText(), "selected-model");

	async function open() {
		const opened = context.waitForEvent("page");
		await openKnowledge(chat, cwd, "note.md");
		const wiki = await opened;
		const ask = wiki.locator(".wiki-ask-toggle"), modal = wiki.locator(".setup-modal");
		const doc = wiki.locator(".wiki-prose .fp-rich-document");
		await doc.or(modal).first().waitFor();
		assert(!await modal.isVisible(), "opening a document must not start onboarding");
		if (await ask.getAttribute("aria-expanded") !== "true") await ask.click();
		return wiki;
	}
	async function check(wiki, name, source) {
		const panel = wiki.locator(".wiki-assistant");
		const target = panel.locator(".chip-model:visible").filter({ hasText: name });
		await target.or(wiki.locator(".setup-modal")).first().waitFor();
		assert(!setupShown && await target.isVisible(), "Wiki should start on " + name + " without a second model setup");
		assert(!wiki.url().includes(name));
		assert(!await wiki.evaluate(() => new URLSearchParams(location.search).has("model")));
		assert.equal(await active.innerText(), source === "chat" ? name : "first-model");
		const start = fixture.requests.length;
		const replies = panel.locator(".messages").getByText("Document check complete.", { exact: true });
		const count = await replies.count();
		if (start) assert(count > 0, "Switching model profiles must preserve the existing document chat");
		await panel.locator(".inputbar textarea").fill("Please check this document.");
		await panel.locator(".inputbar button.send").click();
		await replies.nth(count).waitFor();
		const inference = fixture.requests.slice(start).find(request => request.tools.length);
		assert.deepEqual(inference, { model: name, source, tools: ["wiki_list_documents", "wiki_read", "wiki_search", "wiki_write"] });
		assert(!includesKey(await wiki.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href, document.body.innerText]))));
		assert(!exposed && !includesKey(harness.logs));
	}

	const inherited = await open();
	await check(inherited, "selected-model", "chat");
	assert.equal(await otherModel.innerText(), "first-model");
	await otherChat.close();
	await assert.rejects(readFile(wikiFile), { code: "ENOENT" });
	for (const entry of await readdir(wikiHome, { recursive: true })) {
		if (/\.(?:ya?ml|json)$/.test(entry)) assert(!includesKey(await readFile(join(wikiHome, entry), "utf8")));
	}
	assert(!setupShown);
	await inherited.locator(".wiki-assistant .chip-model:visible").click();
	await inherited.getByRole("button", { name: "管理模型", exact: true }).click();
	await inherited.locator(".setup-modal").filter({ hasText: "聊天中选择的 selected-model" }).waitFor();
	await inherited.locator(".setup-modal .modal-head button").click();
	await inherited.close();
	setupShown = false;

	// Reopen an existing conversation after picking another model in Chat.
	await active.click();
	await chat.locator(".dd-menu-model .dd-item").filter({ hasText: "first-model" }).first().click();
	await active.filter({ hasText: "first-model" }).waitFor();
	// An existing but empty profile (e.g. after an earlier setup prompt)
	// must still inherit without modifying that profile.
	writeProfile(wikiHome, { providers: {} });
	const emptyFile = await readFile(wikiFile, "utf8");
	const switched = await open();
	await check(switched, "first-model", "chat");
	assert.equal(await readFile(wikiFile, "utf8"), emptyFile);

	// Saving a different key from Wiki cannot replace the opener's provider.
	await switched.locator(".wiki-assistant .chip-model:visible").click();
	await switched.getByRole("button", { name: "管理模型", exact: true }).click();
	const form = switched.locator(".omp-provider-form");
	await form.locator("[name=provider]").fill("fixture");
	await form.locator("[name=url]").fill(provider.baseUrl);
	await form.locator("[name=modelId]").fill("from-wiki");
	await form.locator("[name=key]").fill(wikiKey);
	await form.getByRole("button", { name: "保存", exact: true }).click();
	await form.locator(".model-feedback[role=alert]").filter({ hasText: "换一个服务商标识" }).waitFor();
	assert.equal(await readFile(chatFile, "utf8"), original);
	assert.equal(await readFile(wikiFile, "utf8"), emptyFile);
	assert.equal(await form.locator("[name=key]").inputValue(), "");
	// A new provider is shared without copying the opener's key or headers.
	await form.locator("[name=provider]").fill("wiki-provider");
	await form.locator("[name=key]").fill(wikiKey);
	await form.getByRole("button", { name: "保存", exact: true }).click();
	await switched.locator(".wiki-assistant .chip-model").filter({ hasText: "from-wiki" }).waitFor();
	await switched.locator(".setup-modal .modal-head button").click();
	setupShown = false;
	await check(switched, "from-wiki", "wiki");
	await switched.close();

	// The document keeps its own selection and messages across the next reopen.
	const sharedFile = await readFile(wikiFile, "utf8");
	assert(sharedFile.includes("from-wiki") && !sharedFile.includes(chatKey) && !sharedFile.includes(customHeader));
	assert.equal(await active.innerText(), "first-model");
	const configured = await open();
	await check(configured, "from-wiki", "wiki");
	const panel = configured.locator(".wiki-assistant");
	await panel.locator(".chip-model:visible").click();
	await panel.getByRole("button", { name: "管理模型", exact: true }).click();
	await configured.locator(".setup-modal .modal-head button").click();
	assert(await configured.locator(".wiki-prose .fp-rich-document").isVisible());
	assert(await panel.isVisible());
	assert.equal(await readFile(wikiFile, "utf8"), sharedFile);
	const current = parse(await readFile(chatFile, "utf8"));
	assert.deepEqual(current.providers.fixture, parse(original).providers.fixture);
	assert.deepEqual(current.providers["wiki-provider"], parse(sharedFile).providers["wiki-provider"]);
	assert.deepEqual(errors, []);
	if (fixture.failure) throw fixture.failure;
	console.log("PASS Wiki follows the opener, protects Chat credentials, shares new models and keeps its own history and restricted tools");
} finally {
	await browser?.close();
	await harness?.stop();
	await provider.close();
	await removeOmpFixture(root, [env.PI_WEB_OMP_HOME, wikiHome], cachedOmp(process.env.HARNESS_TEST_OMP_CACHE || join(tmpdir(), "pi-harness-test-omp")));
}
