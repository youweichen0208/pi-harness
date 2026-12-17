// Fresh install. No account login and no external model provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openBrowser } from "./lib/omp-browser.mjs";
import { connectWorkbench } from "./lib/omp-workbench.mjs";
import { openPanelShortcut, openWorkbenchView } from "./lib/workbench-navigation.mjs";

const root = await mkdtemp(join(tmpdir(), "omp-setup-ui-"));
const home = join(root, "home"), data = join(root, "data"), cwd = join(root, "project");
const keys = [];
let harness, browser, wiki;
try {
	await mkdir(cwd);
	await mkdir(home);
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data, PI_WEB_OMP_HOME: home } });
	browser = await openBrowser("http://127.0.0.1:" + harness.port, { timeout: 45000 });
	const { page, wire } = browser;
	await wire.wait(() => wire.state?.omp?.needsModel, "first launch without credentials");
	const dialog = page.locator(".setup-modal"), form = dialog.locator(".omp-provider-form");
	await form.waitFor();
	assert(await dialog.evaluate(el => el.contains(document.activeElement)));
	const profile = form.locator("select[name=profile]"), provider = form.locator("input[name=provider]");
	const api = form.locator("input[name=api]"), keyField = form.locator("input[name=key]");
	assert.equal(await profile.count(), 0);
	assert(await dialog.locator(".model-sharing").isVisible());
	assert(await dialog.locator(".model-catalog-empty").isVisible());
	const protocols = ["anthropic-messages", "openai-completions", "openai-responses"];
	assert.deepEqual(await api.evaluateAll(list => list.map(el => el.value)), protocols);
	assert.equal(await keyField.getAttribute("type"), "password");
	assert.equal(await keyField.getAttribute("autocomplete"), "off");
	await page.setViewportSize({ width: 390, height: 844 });
	assert(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0));
	await page.setViewportSize({ width: 1440, height: 900 });
	const save = form.locator("button[type=submit]");
	await provider.fill("invalid provider");
	await save.click();
	assert(!wire.sent.some(m => m.type === "omp_configure_model"));
	const providers = {};
	for (const [index, selected] of protocols.entries()) {
		const apiKey = randomUUID(), modelId = "local-" + index, name = "fixture-" + index, baseUrl = "http://127.0.0.1:1";
		keys.push(apiKey);
		if (index === 1) await openPanelShortcut(page, "models");
		await form.waitFor();
		await form.locator(`input[name=api][value="${selected}"]`).check();
		await provider.fill(name);
		await form.locator("input[name=url]").fill(baseUrl);
		const ids = [modelId, modelId + "-small"];
		const inputs = form.locator("input[name=modelId]");
		await inputs.first().fill(modelId);
		if (await inputs.count() === 1) await form.locator(".model-ids-head button").click();
		await inputs.last().fill(ids[1]);
		await keyField.fill(apiKey);
		await save.click();
		const saveMessage = await wire.wait(() => wire.sent.find(m => m.type === "omp_configure_model" && m.provider === name), "shared setup submission");
		assert.equal(saveMessage.profile, "all");
		assert.deepEqual(saveMessage.modelIds, ids);
		if (!index) {
			await wire.ready();
			await dialog.waitFor({ state: "detached" });
			assert.equal(wire.state.model.provider, name);
			assert.equal(wire.state.omp.needsModel, false);
			wiki = await connectWorkbench(harness.port, { wikiCwd: cwd, timeout: 45000 });
			await wiki.ready();
		} else {
			await form.locator(`[data-model="${name}/${modelId}"] .model-test-button`).waitFor();
			await form.locator(".model-feedback[role=status]").waitFor();
			assert.equal(await keyField.inputValue(), "");
		}
		await wiki.wait(() => wiki.events.some(e => e.type === "models" && e.models.some(m => m.id === name + "/" + ids[1])), "live Wiki catalog");
		providers[name] = { api: selected, apiKey, baseUrl, models: ids.map(id => ({ id, name: id })) };
		for (const target of ["chat", "wiki", "ssh"]) {
			const dir = join(target === "chat" ? home : join(data, "omp", "profiles", target), ".omp", "agent");
			const file = join(dir, "models.yml");
			assert(!(await readdir(dir)).includes("models.json"));
			assert.deepEqual(parse(await readFile(file, "utf8")).providers, providers);
			if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
		}
	}
	// The standalone Wiki form uses the same shared save. It may append a
	// model using its own saved key, but must not replace another Chat key.
	const first = providers["fixture-0"], added = "wiki-added";
	const fromWiki = { type: "omp_configure_model", profile: "all", conversationId: wiki.id, provider: "fixture-0",
		api: first.api, baseUrl: first.baseUrl, modelId: added };
	const wrongKey = randomUUID();
	keys.push(wrongKey);
	wiki.send({ ...fromWiki, apiKey: wrongKey });
	await wiki.wait(() => wiki.events.some(e => e.type === "notice" && e.level === "error" && e.text.includes("provider name")), "protected Chat credential");
	wiki.send(fromWiki);
	await wire.wait(() => wire.events.some(e => e.type === "models" && e.models.some(m => m.id === "fixture-0/" + added)), "live Chat catalog");
	first.models.push({ id: added, name: added });
	for (const dir of [home, join(data, "omp", "profiles", "wiki"), join(data, "omp", "profiles", "ssh")]) {
		assert.deepEqual(parse(await readFile(join(dir, ".omp", "agent", "models.yml"), "utf8")).providers, providers);
	}
	const expectedIds = Object.entries(providers).flatMap(([name, p]) => p.models.map(m => name + "/" + m.id)).sort();
	await wiki.wait(() => wiki.events.some(event => event.type === "models" && event.models.length === expectedIds.length), "shared Wiki catalog");
	assert.deepEqual(wiki.events.findLast(e => e.type === "models").models.map(m => m.id).sort(), expectedIds);
	await page.keyboard.press("Escape");
	await openWorkbenchView(page, "playground");
	await page.locator("#pg-chat-tab").click();
	await wire.wait(() => wire.events.some(e => e.type === "playground_chat_state" && e.state.models.length === expectedIds.length), "Playground catalog");
	const pg = wire.events.findLast(e => e.type === "playground_chat_state").state;
	assert.deepEqual(pg.models.map(m => m.provider + "/" + m.id).sort(), expectedIds);
	for (const key of keys) assert(!JSON.stringify([wire.events, wiki.events]).includes(key) && !harness.logs.includes(key) && !(await page.locator("body").innerText()).includes(key));
	assert.equal(wire.sent.filter(m => m.type === "omp_configure_model").length, 3);
	assert(!wire.sent.some(m => m.type === "prompt" || m.type === "login_provider" || m.type === "omp_test_model"));
	console.log("PASS OMP first launch, one save across four isolated entry points, all supported APIs and no credential echo");
} finally {
	wiki?.close();
	await browser?.close();
	await harness?.stop();
	await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
