// Compaction / branch summaries expose their SDK file list as rows, not raw XML.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { portUp } from "./lib/port-utils.mjs";
import { testEnv } from "./lib/test-env.mjs";

const port = Number(process.env.PI_TEST_PORT || 9436);
assert(port >= 8900);
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-summary-files-")));
const agent = join(root, "agent");
const cwd = join(root, "work");
mkdirSync(cwd, { recursive: true });
const sessions = join(agent, "sessions", `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
mkdirSync(sessions, { recursive: true });

const summary = [
	"## Goals",
	"Keep the transcript readable.",
	"",
	"<read-files>",
	join(cwd, "web/src/components/Message.tsx"),
	join(cwd, "server/serialize.ts"),
	"</read-files>",
	"",
	"<modified-files>",
	join(cwd, "server/protocol.ts"),
	"</modified-files>",
].join("\n");
const id = "summary-files";
writeFileSync(join(sessions, `2026-09-28T00-00-00-000Z_${id}.jsonl`), [
	{ type: "session", version: 3, id, timestamp: "2026-09-28T00:00:00.000Z", cwd },
	{ type: "message", id: "u1", parentId: null, timestamp: "2026-09-28T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "SUMMARY_FILES_FIXTURE" }], timestamp: Date.now() } },
	{ type: "compaction", id: "c1", parentId: "u1", timestamp: "2026-09-28T00:00:02.000Z", summary, tokensBefore: 1234 },
	{ type: "branch_summary", id: "b1", parentId: "c1", timestamp: "2026-09-28T00:00:03.000Z", fromId: "c1", summary: `Branch note.\n\n<modified-files>\n${join(cwd, "docs/ui-design.md")}\n</modified-files>` },
].map((row) => JSON.stringify(row)).join("\n") + "\n");

let server, browser;
try {
	assert.equal(await portUp(port), false, `port ${port} is occupied`);
	server = spawn(process.execPath, ["dist/server/index.js"], {
		env: { ...testEnv(), PORT: String(port), PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: agent },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let logs = "";
	server.stdout.on("data", (data) => logs += data);
	server.stderr.on("data", (data) => logs += data);
	for (let i = 0; i < 120 && !await portUp(port); i++) await sleep(100);
	assert(await portUp(port), `server did not start\n${logs.slice(-2000)}`);

	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	const errors = [];
	page.on("pageerror", (error) => errors.push(error.message));
	// No credential fixture: the only thing the shell needs is a configured provider.
	await page.routeWebSocket("**/ws", (route) => {
		const upstream = route.connectToServer();
		upstream.onMessage((wire) => {
			const message = JSON.parse(wire.toString());
			if (message.type === "snapshot" || message.type === "snapshot_delta") message.state.piConfigured = true;
			route.send(JSON.stringify(message));
		});
		route.onMessage((wire) => upstream.send(wire));
	});
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator(".summary-files").first().waitFor({ timeout: 20000 });

	const body = await page.locator(".messages").innerText();
	assert(!body.includes("SUMMARY_FILES_FIXTURE"), "the compacted user turn belongs to the summary, not the transcript");
	assert(!body.includes("<read-files>"), "raw <read-files> tag must not reach the transcript");
	assert(!body.includes("<modified-files>"), "raw <modified-files> tag must not reach the transcript");
	assert(body.includes("Keep the transcript readable."), "summary prose survives the strip");

	const cards = page.locator(".summary-files");
	assert.equal(await cards.count(), 2, "compaction and branch summaries each render a file card");

	const compaction = page.locator(".summary-files").first();
	const groupLabels = await compaction.locator(".summary-files-label").allInnerTexts();
	assert.deepEqual(groupLabels, ["修改文件", "读取文件"], "modified files sort before read files");
	assert.deepEqual(await compaction.locator(".summary-files-count").allInnerTexts(), ["1", "2"]);

	// Absolute workspace paths are relativized; rows stay collapsed until expanded.
	assert.equal(await compaction.locator(".summary-files-group").nth(1).locator(".summary-files-list").isVisible(), false, "file rows start collapsed");
	await compaction.locator(".summary-files-group > summary").nth(1).click();
	const rows = compaction.locator(".summary-files-group").nth(1).locator(".summary-files-list button");
	assert.equal(await rows.count(), 2);
	assert.deepEqual(await rows.allInnerTexts(), ["web/src/components/Message.tsx", "server/serialize.ts"]);
	assert.deepEqual(await rows.evaluateAll((nodes) => nodes.map((node) => node.title)), [join(cwd, "web/src/components/Message.tsx"), join(cwd, "server/serialize.ts")]);

	const branch = page.locator(".summary-files").nth(1);
	assert.deepEqual(await branch.locator(".summary-files-label").allInnerTexts(), ["修改文件"]);
	await branch.locator(".summary-files-group > summary").click();
	assert.deepEqual(await branch.locator(".summary-files-list button").allInnerTexts(), ["docs/ui-design.md"]);

	assert.deepEqual(errors, [], "no page errors");
	console.log("summary-files UI ok");
} finally {
	await browser?.close().catch(() => {});
	server?.kill("SIGTERM");
}
