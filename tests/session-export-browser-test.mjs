import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { offlineCase } from "./lib/omp-suite.mjs";
import { nonce } from "./lib/omp-case-utils.mjs";

await offlineCase("export-browser", async c => {
	const code = nonce(), secret = "synthetic-" + nonce();
	c.reply = () => code;
	const wire = await c.start();
	const { page } = c.browser;
	assert.equal(await wire.turn("Prepare a download. api_key=" + secret, { browser: c.browser }), code);
	await c.browser.answerVisible(code);
	for (const format of ["html", "jsonl"]) {
		const [download, request] = await Promise.all([page.waitForEvent("download"), c.browser.submit("/export " + format)]);
		await wire.wait(() => wire.events.some(e => e.type === "prompt_result" && e.requestId === request.requestId && e.ok && e.commandExecuted), "export command");
		assert.equal(download.suggestedFilename(), "omp-session-" + wire.id + "." + format);
		const source = await readFile(await download.path(), "utf8");
		assert(!source.includes(secret), "Secret in exported source");
		const content = format === "html" ? Buffer.from(source.match(/id="session-data"[^>]*>([A-Za-z0-9+/=\s]+)</)[1], "base64").toString() : source;
		assert(content.includes(code) && content.includes("[REDACTED]") && !content.includes(secret), "Wrong or unredacted payload");
		if (format === "jsonl") {
			const rows = content.trim().split("\n").map(line => JSON.parse(line));
			const header = rows[0].type === "title" ? rows[1] : rows[0];
			assert.equal(header.type, "session", "Native session header must follow any optional title slot");
			assert.equal(header.id, wire.id);
			assert(rows.some(e => e.message?.role === "assistant"));
		}
		await download.delete();
	}
	assert.equal(c.requests.length, 1);
	c.evidence.push("native HTML and JSONL downloads via chat, decoded payloads redacted");
}, { browser: true });
