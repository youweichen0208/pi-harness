// Exercise native command effects and lost receipts with real OMP and Chromium.
// An unfinished durable claim models the crash boundary without killing OMP.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { PromptReceipts } from "../dist/server/prompt-receipts.js";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("receipts", async c => {
	const directory = join(c.profile, "extensions");
	const count = join(c.cwd, "calls");
	const ledger = join(c.data, "omp");
	await Promise.all([directory, ledger].map(dir => mkdir(dir, { recursive: true })));
	const orphan = { type: "prompt", requestId: "unfinished", text: "/receipt-test orphan" };
	assert.equal(new PromptReceipts(ledger).begin(c.clientId, orphan.requestId, { text: orphan.text }), null);
	await writeFile(join(directory, "receipt.ts"), `import { appendFileSync } from 'node:fs';
export default function(pi) {
	pi.registerCommand('receipt-test', { handler: async args => {
		appendFileSync(${JSON.stringify(count)}, args + '\\n');
	} });
}`);
	const calls = () => existsSync(count) ? readFileSync(count, "utf8").trim().split("\n") : [];
	let wire = await c.start();
	const exchange = async message => {
		const offset = wire.events.length;
		wire.send(message);
		return wire.wait(() => wire.events.slice(offset).find(m => m.type === "prompt_result" &&
			m.requestId === message.requestId && m.receipt !== "processing"), "receipt " + message.requestId);
	};
	const query = requestId => exchange({ type: "query_prompt_receipt", requestId });
	assert.equal((await query(orphan.requestId)).receipt, "unknown");
	assert.equal((await exchange(orphan)).receipt, "unknown");
	const target = { cwd: wire.state.cwd, conversationId: wire.id, sessionId: wire.state.sessionId };
	const prompt = { type: "prompt", requestId: "once", text: "/receipt-test once", target };
	assert.equal((await exchange(prompt)).receipt, "accepted");
	assert.equal((await exchange(prompt)).receipt, "accepted");
	assert.equal((await exchange({ ...prompt, text: "/receipt-test changed" })).receipt, "conflict");
	wire.close();
	wire = await c.connect();
	await wire.ready(c.model);
	assert.equal((await query("once")).receipt, "accepted");
	wire = await c.restart();
	assert.equal((await query("once")).receipt, "accepted");
	assert.equal((await exchange(prompt)).receipt, "accepted");
	assert.equal((await exchange({ ...prompt, requestId: "stale", target: { ...target, sessionId: "stale" } })).receipt, "rejected");
	assert.deepEqual(calls(), ["once"]);
	wire = await c.connect({ clientId: "other-client" });
	await wire.ready(c.model);
	assert.equal((await query("once")).receipt, "missing");
	c.evidence.push("unknown claim protected, conflict, duplicate, stale target, reconnect, restart and client isolation");
	const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	try {
		const page = await browser.newPage();
		page.setDefaultTimeout(25000);
		const errors = [], prompts = [], queries = [];
		page.on("pageerror", error => errors.push(error.message));
		let drop = true, hold = false, unknown = false, held;
		await page.routeWebSocket("**/ws", socket => {
			const upstream = socket.connectToServer();
			socket.onMessage(raw => {
				const m = JSON.parse(String(raw));
				if (m.type === "query_prompt_receipt") queries.push(m.requestId);
				if (m.type === "prompt") {
					prompts.push(m.requestId);
					if (unknown) {
						socket.send(JSON.stringify({ type: "prompt_result", requestId: m.requestId, ok: false, receipt: "unknown" }));
						return;
					}
				}
				upstream.send(raw);
			});
			upstream.onMessage(raw => {
				const m = JSON.parse(String(raw));
				if (m.type === "prompt_result" && m.receipt === "accepted") {
					if (drop) { drop = false; socket.close({ code: 1012, reason: "test reconnect" }); return; }
					if (hold) { held = m; return; }
				}
				socket.send(raw);
			});
		});
		await page.goto(c.url);
		const input = page.locator(".inputbar textarea:not(:disabled)");
		const submit = async arg => { await input.fill("/receipt-test " + arg); await input.press("Enter"); };
		const pendingCleared = () => page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith("pi-pending-prompt:")));
		await submit("disconnect");
		await wire.wait(() => !drop, "dropped receipt");
		await input.fill("Newer draft survives reconnect");
		await pendingCleared();
		assert(queries.includes(prompts[0]));
		assert.equal(await input.inputValue(), "Newer draft survives reconnect");
		hold = true;
		await submit("reload");
		await wire.wait(() => held, "held receipt");
		hold = false;
		await page.reload();
		await pendingCleared();
		assert(queries.includes(prompts[1]));
		assert.equal(await input.inputValue(), "");
		assert.deepEqual(calls(), ["once", "disconnect", "reload"]);
		unknown = true;
		await submit("uncertain");
		await page.getByRole("status").filter({ hasText: "发送结果尚未确认" }).waitFor();
		assert.equal(await input.inputValue(), "/receipt-test uncertain");
		assert.equal(prompts.length, 3);
		unknown = false;
		await input.press("Enter");
		await page.waitForFunction(() => document.querySelector(".inputbar textarea")?.value === "");
		assert.equal(new Set(prompts).size, 4);
		assert.deepEqual(calls(), ["once", "disconnect", "reload", "uncertain"]);
		assert.deepEqual(errors, []);
		c.evidence.push("disconnect and reload queried receipts, newer draft retained, unknown required explicit resubmission");
	} finally { await browser.close(); }
}, { noRequests: true });
