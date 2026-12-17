import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { ProviderAuthService } from "../dist/server/pi/provider-auth.js";

test("OAuth replacement requires consent, honours cancellation and never echoes submitted credentials", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-auth-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	const authPath = join(dir, "auth.json"), id = "login-fixture";
	const key = randomUUID(), access = randomUUID(), refresh = randomUUID(), secret = randomUUID();
	await writeFile(authPath, JSON.stringify({ [id]: { type: "api_key", key } }), { mode: 0o600 });
	const runtime = await ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
	let count = 0, changes = 0;
	runtime.registerNativeProvider({ id, name: "Offline login", getModels: () => [], auth: { oauth: {
		async login(interaction) {
			count++;
			interaction.notify({ type: "device_code", userCode: "device", verificationUri: "https://example.invalid" });
			const code = await interaction.prompt({ type: "manual_code", message: "Paste code" });
			assert.equal(code, secret);
			return { type: "oauth", access, refresh, expires: Date.now() + 3600_000 };
		},
		async refresh() { throw Error("Unexpected refresh"); },
		toAuth(cred) { return { apiKey: cred.access }; },
	} } });
	const events = [];
	const service = new ProviderAuthService(() => runtime, m => {
		events.push(m);
		const state = m.state;
		if (!state?.prompt) return;
		const { requestId, prompt } = state;
		queueMicrotask(() => {
			service.respond(randomUUID(), prompt.id, "invalid");
			service.respond(requestId, randomUUID(), "invalid");
			if (prompt.kind === "manual_code") service.respond(requestId, prompt.id, secret);
			else if (proceed) service.respond(requestId, prompt.id, "replace");
			else service.cancel(requestId);
		});
	}, async () => { changes++; }, () => "offline-device");
	let proceed = false;
	await service.login(id);
	assert.equal(events.at(-1).state.phase, "cancelled");
	assert.equal(count, 0);
	assert.equal((await runtime.listCredentials()).find(c => c.providerId === id)?.type, "api_key");
	proceed = true;
	await service.login(id);
	assert.equal(events.at(-1).state.phase, "success", events.at(-1).state.message);
	assert.equal(count, 1);
	assert.equal(changes, 1);
	assert(events.some(m => m.state?.code === "device"));
	assert.equal((await runtime.getAuth(id)).auth.apiKey, access);
	await service.logout(id);
	assert.equal(changes, 2);
	assert(!(await runtime.listCredentials()).some(c => c.providerId === id));
	for (const value of [access, refresh, key, secret]) assert(!JSON.stringify(events).includes(value));
	await runtime.settleCredentialWrites();
});
