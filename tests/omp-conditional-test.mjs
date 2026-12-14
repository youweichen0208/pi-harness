// Real locked RPC and WebSocket. Each case has an isolated home, workspace
// and credential database. No external sign-in or audio device is involved.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

const browser = process.argv.includes("--browser");

await offlineCase("native-account", async c => {
	const provider = "isolated-test", dir = join(c.profile, "extensions");
	const access = randomUUID(), refresh = randomUUID();
	await mkdir(dir, { recursive: true });
	// Register through OMP's public extension API. No browser is ever directed
	// to a real provider, and no third-party tokens are read or generated.
	await writeFile(join(dir, "account.ts"), `export default function(pi) {
		pi.registerProvider("${provider}", {
			api: "anthropic-messages", baseUrl: "http://127.0.0.1:1",
			oauth: {
				name: "Isolated Login",
				async login(cb) {
					cb.onAuth({url:"https://127.0.0.1:19999/fixture", instructions:"Isolated sign-in"});
					const reply = await cb.onPrompt({message:"Fixture consent"});
					if (reply !== "accept") throw Error("Consent declined");
					return {access:"${access}", refresh:"${refresh}", expires:Date.now() + 3600000, accountId:"test-account", email:"fixture@example.invalid"};
				},
				getApiKey(auth) { return auth.access; },
			},
		});
	}`);
	let wire = await c.start();
	const account = async (loggedIn, after = 0) => wire.wait(() => wire.events.slice(after).some(m => m.type === "models" &&
		m.accounts?.some(a => a.provider === provider && a.enabled && a.loggedIn === loggedIn)), "native account state " + loggedIn, 7000);
	const list = () => wire.request({ type: "list_logout_accounts", requestId: randomUUID(), provider, conversationId: wire.id },
		m => m.type === "logout_accounts" && m.provider === provider && m.conversationId === wire.id);
	const checkPrivate = () => {
		for (const secret of [access, refresh]) assert(!JSON.stringify(wire.events).includes(secret), "Raw fixture credential on WebSocket");
	};
	await account(false);
	if (!browser) assert.deepEqual((await list()).accounts, []);
	const after = wire.events.length;
	const clickProvider = async () => {
		const { page } = c.browser;
		await page.locator(".input-tools .chip-model").first().click();
		const row = page.locator(".model-account-entry").filter({ hasText: "Isolated Login" });
		await row.click({ timeout: 6000 });
	};
	if (browser) await clickProvider();
	else wire.send({ type: "login_provider", provider, conversationId: wire.id });
	const request = await wire.wait(() => wire.events.slice(after).find(e => e.type === "dialog" && e.kind === "input" && e.title === "Fixture consent"), "OMP login UI", 7000);
	assert(wire.events.slice(after).some(e => e.type === "notice" && e.text.includes("https://127.0.0.1:19999/fixture")));
	if (browser) {
		const prompt = c.browser.page.getByRole("textbox", { name: "Fixture consent" });
		await prompt.fill("accept");
		await prompt.press("Enter");
	} else wire.send({ type: "dialog_response", conversationId: wire.id, id: request.id, value: "accept" });
	const login = wire.sent.find(m => m.type === "login_provider");
	assert.equal(login.conversationId, wire.id);
	await account(true, after);
	const inspectInBrowser = async () => {
		const after = wire.events.length;
		await clickProvider();
		const row = c.browser.page.locator(".setup-modal .omp-accounts-list li").filter({ hasText: "Isolated Login" });
		await row.locator(".omp-account-row button").click();
		await row.locator(".omp-credential-row button").waitFor();
		return wire.wait(() => wire.events.slice(after).find(m => m.type === "logout_accounts" && m.provider === provider &&
			m.conversationId === wire.id), "matching account list");
	};
	const { accounts } = browser ? await inspectInBrowser() : await list();
	assert.equal(accounts.length, 1);
	assert.equal(accounts[0].provider, provider);
	assert.equal(accounts[0].type, "oauth");
	const credentialId = accounts[0].credentialId;
	assert(Number.isInteger(credentialId));
	checkPrivate();
	wire = await c.restart();
	await account(true);
	assert.equal((browser ? await inspectInBrowser() : await list()).accounts[0].credentialId, credentialId);
	const start = wire.events.length;
	if (browser) {
		const row = c.browser.page.locator(".setup-modal .omp-accounts-list li").filter({ hasText: "Isolated Login" });
		await row.locator(".omp-credential-row button").click();
		await row.waitFor({ state: "hidden" });
	} else wire.send({ type: "logout_provider", requestId: randomUUID(), provider, credentialId, conversationId: wire.id });
	const logout = await wire.wait(() => wire.sent.find(m => m.type === "logout_provider"), "targeted logout");
	assert.equal(logout.credentialId, credentialId);
	assert.equal(logout.conversationId, wire.id);
	await account(false, start);
	await wire.wait(() => wire.events.slice(start).some(m => m.type === "logout_accounts" && m.provider === provider &&
		m.conversationId === wire.id && m.requestId === logout.requestId && !m.error && !m.accounts.length), "authoritative post-logout account list");
	assert.equal(wire.sent.slice(wire.sent.indexOf(logout) + 1).filter(m => m.type === "list_logout_accounts").length, 0);
	if (!browser) assert.deepEqual((await list()).accounts, []);
	checkPrivate();
	wire = await c.restart();
	await account(false);
	if (!browser) assert.deepEqual((await list()).accounts, []);
	checkPrivate();
	c.evidence.push("isolated OMP OAuth provider, consent, persistent account, targeted logout, two cold restarts");
	assert(!wire.sent.some(m => m.type === "prompt"));
}, { browser, noRequests: true });

if (browser) await offlineCase("native-prediction", async c => {
	const wire = await c.start({ settings: { spelling: { autocomplete: "ngram" } } });
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	const tools = page.locator(".main-composer");
	const complete = tools.getByRole("button", { name: "Complete draft" });
	const suggestion = tools.locator(".composer-suggestion");
	for (const accepted of [true, false]) {
		const before = wire.sent.length;
		const text = accepted ? "Please review the documen" : "This is an exampl";
		await input.fill(text);
		await tools.locator(".composer-tools-trigger").click();
		if (!accepted) {
			await tools.getByRole("button", { name: "Draft", exact: true }).click();
			assert(await complete.isVisible(), "draft mode surfaces OMP completion directly");
			assert(!wire.sent.slice(before).some(m => m.type === "omp_prediction" || m.type === "prompt"));
		}
		await complete.click();
		const request = await wire.wait(() => wire.sent.slice(before).find(m => m.type === "omp_prediction"), "draft prediction");
		assert.equal(request.text, text);
		assert.equal(request.cursor, text.length);
		const result = await wire.wait(() => wire.events.find(m => m.type === "omp_prediction_result" && m.requestId === request.requestId),
			"native ngram completion", 25000);
		assert(result.suffix?.length && result.conversationId === wire.id);
		await suggestion.waitFor();
		assert.equal(await suggestion.locator(".composer-suggestion-text").textContent(), result.suffix);
		assert.match(await suggestion.innerText(), /Insert into draft/);
		if (accepted) {
			// A selection made just after accepting belongs to the next edit.
			// A delayed caret restoration would undo it and make typing append.
			const selection = await suggestion.evaluate(async button => {
				const draft = document.querySelector(".inputbar textarea");
				button.click();
				await Promise.resolve();
				draft.select();
				await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
				return [draft.selectionStart, draft.selectionEnd];
			});
			assert.deepEqual(selection, [0, (text + result.suffix).length]);
		} else await tools.getByRole("button", { name: "Cancel" }).click();
		await suggestion.waitFor({ state: "hidden" });
		const feedback = await wire.wait(() => wire.sent.slice(before).find(m => m.type === "omp_prediction" && m.feedback), "completion feedback");
		assert.equal(feedback.requestId, request.requestId);
		assert.deepEqual(feedback.feedback, { suggestion: result.suffix, accepted });
		assert.equal(await input.inputValue(), accepted ? text + result.suffix : text);
	}
	assert(!wire.sent.some(m => m.type === "prompt"));
	c.evidence.push("native ngram suffix, explicit insert and rejection via browser, no draft submitted");
}, { browser: true, noRequests: true });
