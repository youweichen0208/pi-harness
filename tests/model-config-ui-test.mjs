// Fresh install. No account login and no external model provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openBrowser } from "./lib/omp-browser.mjs";

const root = await mkdtemp(join(tmpdir(), "omp-setup-ui-"));
const home = join(root, "home"), data = join(root, "data"), cwd = join(root, "project");
const keys = [];
let harness, browser;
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
	const api = form.locator("select:not([name])"), keyField = form.locator("input[name=key]");
	assert.deepEqual(await profile.locator("option").evaluateAll(list => list.map(o => o.value)), ["chat", "wiki", "ssh", "playground"]);
	const protocols = ["anthropic-messages", "openai-completions", "openai-responses"];
	assert.deepEqual(await api.locator("option").allTextContents(), protocols);
	assert.equal(await keyField.getAttribute("type"), "password");
	assert.equal(await keyField.getAttribute("autocomplete"), "off");
	await page.setViewportSize({ width: 390, height: 844 });
	assert(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0));
	await page.setViewportSize({ width: 1440, height: 900 });
	const save = form.locator("button[type=submit]");
	await provider.fill("invalid provider");
	await save.click();
	assert(!wire.sent.some(m => m.type === "omp_configure_model"));
	const files = new Map();
	for (const target of ["wiki", "ssh", "playground", "chat"]) {
		const apiKey = randomUUID(), modelId = "local-" + target, baseUrl = "http://127.0.0.1:1";
		const selected = protocols[keys.length % protocols.length];
		keys.push(apiKey);
		await profile.selectOption(target);
		await provider.fill("fixture");
		await api.selectOption(selected);
		await form.locator("input[name=url]").fill(baseUrl);
		await form.locator("input[name=modelId]").fill(modelId);
		await keyField.fill(apiKey);
		await save.click();
		await wire.wait(() => wire.sent.some(m => m.type === "omp_configure_model" && m.modelId === modelId && m.profile === target), "setup submission");
		if (target === "chat") {
			await wire.ready(modelId);
			await dialog.waitFor({ state: "detached" });
			assert.equal(wire.state.model.provider, "fixture");
			assert.equal(wire.state.omp.needsModel, false);
		} else {
			await wire.wait(() => wire.events.some(m => m.type === "notice" && m.level === "info" && m.text.includes(modelId)), "restricted model saved");
			assert.equal(await keyField.inputValue(), "");
			assert(wire.state.omp.needsModel, "Configuring a restricted assistant must not select a chat model");
		}
		const dir = join(target === "chat" ? home : join(data, "omp", "profiles", target), ".omp", "agent");
		const file = join(dir, "models.yml"), content = await readFile(file, "utf8");
		files.set(file, content);
		assert(!((await readdir(dir)).includes("models.json")));
		assert.deepEqual(parse(content).providers, { fixture: { api: selected, apiKey, baseUrl, models: [{ id: modelId, name: modelId }] } });
		if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
	}
	for (const [file, saved] of files) assert.equal(await readFile(file, "utf8"), saved);
	for (const key of keys) assert(!JSON.stringify(wire.events).includes(key) && !harness.logs.includes(key) && !(await page.locator("body").innerText()).includes(key));
	assert.equal(wire.sent.filter(m => m.type === "omp_configure_model").length, 4);
	assert(!wire.sent.some(m => m.type === "prompt" || m.type === "login_provider"));
	console.log("PASS OMP first launch, four isolated profiles, all supported APIs and no credential echo");
} finally {
	await browser?.close();
	await harness?.stop();
	await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
