// Opt-in only. Supply --omp-model=provider/id for a vision-capable Messages model.
// A local, isolated Electron window, synthetic page and new profile are used.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { _electron } from "playwright-core";
import { boundedModelRelay } from "./lib/bounded-model-relay.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { ompModel } from "./lib/omp-options.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { observeWorkbench, toolCalls, toolName } from "./lib/omp-workbench.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";

const { values } = parseArgs({ options: { "omp-model": { type: "string" }, report: { type: "string" } } });
if (!values["omp-model"]) throw Error("Opt in with --omp-model=provider/id");
const config = await ompModel(values["omp-model"]);
if (!config.vision) throw Error("Select an image-capable model");
const { model, provider, apiKey, baseUrl, reasoning, contextWindow, maxTokens } = config;
// Reserve the output before any paid calls, even on a repeated invocation.
const reportFd = values.report ? openSync(values.report, "wx", 0o600) : undefined;
const root = mkdtempSync(join(tmpdir(), "pi-web-live-"));
const home = join(root, "home"), cwd = join(root, "project");
const code = String(randomInt(100000, 1000000)), sample = randomUUID().slice(0, 8);
const receipt = randomUUID().slice(0, 8), pixelReceipt = randomUUID().slice(0, 8);
const evidence = process.env.PI_UI_EVIDENCE_DIR;
const report = { model, stages: [], approvals: 0, actions: [], ok: false };
const site = createServer((req, res) => {
	if (req.url !== "/") return res.writeHead(404).end();
	res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
	res.end(`<!doctype html><title>Sample Lab</title><style>
		body{font:18px system-ui;color:#273041;padding:24px;margin:0;background:white}
		small{letter-spacing:.15em;color:#697382} input,button{padding:10px;border:1px solid #ddd;border-radius:10px;font:inherit}
		button{background:#2168df;color:white;margin-top:12px} input{width:85%;display:block;margin-top:6px}
		canvas{display:block;width:265px;max-width:100%}h1{font-size:26px}
		#target{position:fixed;inset:0;width:100%;height:100%}
		#result{position:relative;font-weight:600;color:#176348;pointer-events:none}
	</style>
	<main><small>LAB / LOCAL</small><h1>Sample Lab</h1><p>Sample: ${sample}</p>
	<canvas width="530" height="160"></canvas>
	<label>Sample name<input type="text" maxlength="22"></label><button>Save sample</button></main>
	<p id="result"></p>
	<script>
		const ctx = document.querySelector("canvas").getContext("2d");
		ctx.fillStyle = "#203b6d";
		ctx.font = "bold 108px monospace";
		ctx.fillText("${code}", 6, 110);
		window.saved = window.hits = 0;
		const output = document.getElementById("result");
		document.querySelector("button").onclick = () => {
			window.saved++;
			if (document.querySelector("input").value !== "Blue-${sample}") {
				output.textContent = "Check the sample name";
				return;
			}
			document.querySelector("main").remove();
			const target = document.createElement("canvas");
			target.id = "target";
			target.ariaLabel = "Color board";
			target.width = innerWidth;
			target.height = innerHeight;
			document.body.prepend(target);
			const ctx = target.getContext("2d");
			const x = innerWidth * ${randomInt(2) ? .27 : .73}, y = innerHeight * .52;
			const radius = Math.min(innerWidth, innerHeight) * .215;
			ctx.fillStyle = "#1260d8";
			ctx.beginPath();
			ctx.arc(x, y, radius, 0, Math.PI * 2);
			ctx.fill();
			output.textContent = "Receipt ${receipt}";
			target.onclick = event => {
				window.hits++;
				output.textContent = Math.hypot(event.clientX - x, event.clientY - y) <= radius ? "Hit ${pixelReceipt}" : "Missed";
			};
		};
	</script>`);
});

let app, relay;
try {
	mkdirSync(cwd);
	if (evidence) mkdirSync(evidence, { recursive: true });
	await listenIsolated(site);
	const origin = "http://127.0.0.1:" + site.address().port;
	let screenshot;
	relay = await boundedModelRelay(baseUrl, {
		apiKey, model, maxRequests: 24, minIntervalMs: 1200, timeoutMs: 15 * 60000, stopOnRefusal: true,
		observe(payload) {
			const body = JSON.stringify(payload);
			assert(![apiKey, relay.token, process.cwd()].some(value => body.includes(value)));
			if (!screenshot) for (const { content } of payload.messages) {
				if (!Array.isArray(content)) continue;
				for (const part of content) {
					const blocks = part.type === "tool_result" && Array.isArray(part.content) ? part.content : [part];
					const image = blocks.find(b => b.type === "image" && b.source?.type === "base64");
					if (image) screenshot = Buffer.from(image.source.data, "base64");
				}
			}
		},
	});
	const profile = profileEnv(join(root, "data"), {
		home, settings: { tools: { commands: false }, modelRoles: { default: provider + "/" + model }, dev: { autoqa: false } },
		models: { providers: { [provider]: {
			api: "anthropic-messages", baseUrl: relay.baseUrl, apiKey: relay.token,
			models: [{ id: model, name: model, reasoning, input: ["text", "image"], contextWindow, maxTokens }],
		} } },
	});
	app = await _electron.launch({
		args: [".", "--user-data-dir=" + join(root, "profile")],
		env: testEnv({ HOME: home, USERPROFILE: home, PI_WEB_CWD: cwd, ...profile }),
	});
	const wire = observeWorkbench({ timeout: 120000, check() {
		if (relay.exhausted || relay.refusal) throw Error("Gateway limit");
	} });
	const page = await wire.wait(() => app.windows().find(p => p.url().startsWith("http://127.0.0.1:")), "desktop window");
	page.setDefaultTimeout(30000);
	page.on("websocket", ws => {
		if (new URL(ws.url()).pathname !== "/ws") return;
		ws.on("framesent", ({ payload }) => wire.sent.push(JSON.parse(String(payload))));
		ws.on("framereceived", ({ payload }) => wire.receive(payload));
	});
	await page.evaluate(() => localStorage.setItem("pi-harness:lang", "zh"));
	await page.reload();
	await wire.ready(model);
	assert(!wire.state.omp.permissions?.desktop && !wire.state.omp.permissions?.browserGlobal);
	const composer = page.locator(".inputbar textarea");
	const browser = { async submit(text) {
		const after = wire.sent.length;
		await composer.fill(text);
		await composer.press("Enter");
		return wire.wait(() => wire.sent.slice(after).find(m => m.type === "prompt"), "desktop prompt");
	} };
	async function turn(stage, text, expected) {
		const start = wire.messages.length;
		const answer = await wire.turn(text, { browser, timeout: 240000 });
		const messages = wire.messages.slice(start);
		const actions = [];
		for (const call of toolCalls(messages)) {
			assert.equal(toolName(call.name), "embedded_browser");
			const result = messages.find(m => m.role === "toolResult" && m.toolCallId === call.id);
			const { action } = call.argumentsText ? JSON.parse(call.argumentsText) : call.arguments;
			const ok = !!result && !result.isError;
			report.actions.push({ stage, action, ok });
			if (ok) actions.push(action);
		}
		for (const name of expected) assert(actions.includes(name), stage + " missing action " + name);
		return answer;
	}

	async function confirmTurn(stage, prompt, expected, label) {
		const confirmation = page.locator(".browser-confirmation");
		const pending = turn(stage, prompt, expected);
		const result = await Promise.race([pending, confirmation.waitFor({ timeout: 180000 }).then(() => null)]);
		assert(result === null, "Missing local confirmation");
		const text = await confirmation.locator(".browser-confirmation-text span").first().innerText();
		assert(text.startsWith(new URL(origin).host + " · ") && text.includes(label), "Unexpected confirmation target");
		if (evidence) await confirmation.screenshot({ path: join(evidence, model + "-" + stage + ".png") });
		await confirmation.getByRole("button").last().click();
		report.approvals++;
		return pending;
	}
	await openWorkbenchView(page, "browser");
	await page.locator(".embedded-viewport").waitFor();
	const input = page.locator(".embedded-toolbar input");
	await input.fill(origin);
	await input.press("Enter");
	await page.locator('.embedded-tabs [aria-pressed="true"][aria-busy="false"]').filter({ hasText: "Sample Lab" }).waitFor();
	const read = await turn("observe",
		"仅用内置浏览器工具查看右侧当前网页。先列出标签页，再读取页面，最后用截图看画布上的六位数字。返回 Sample 字段里的编号和这六位数字。不要导航。",
		["tabs", "read", "view"]);
	assert(read.includes(sample) && read.includes(code) && screenshot, "Page text or canvas code missing");
	if (evidence) writeFileSync(join(evidence, model + "-view.jpg"), screenshot);
	report.stages.push("tabs, page text and image-only random digits");

	const before = wire.sent.filter(m => m.type === "prompt").length;
	await composer.fill("返回蓝色数字");
	await page.locator(".browser-ask").click();
	assert((await composer.inputValue()).startsWith("请用内置浏览器查看当前标签页，返回蓝色数字"));
	await page.locator(".browser-capture").click();
	await page.locator(".inputbar .attach-chip.image").waitFor();
	assert.equal(wire.sent.filter(m => m.type === "prompt").length, before);
	const attached = await turn("attach", "识别附图里蓝色的六位数字。只返回这六个数字，不要调用工具。", []);
	assert(attached.includes(code));
	report.stages.push("editable Web draft and screenshot attachment");

	const value = await confirmTurn("save",
		"仅用内置浏览器重新读取当前页。在 Sample name 输入 Blue- 后接网页上 Sample 的编号，点击 Save sample 一次。每次动作前用 read 获取最新 snapshot，提交后再读取并只返回回执号。不要导航。",
		["fill", "click", "read"], "Save sample");
	assert(value.includes(receipt), "Missing form receipt");
	report.stages.push("entered text and saved sample");
	const hit = await confirmTurn("point",
		"仅用内置浏览器。先用 view 截图查看当前页，根据返回的实际图片宽高和画面，在蓝色圆形正中间用 clickAt 点击一次。使用截图像素坐标和该次 view 的 snapshot。再 read 读取页面新出现的 Hit 编号并返回，不要导航。",
		["view", "clickAt", "read"], "Color board");
	assert(hit.includes(pixelReceipt), "Missing target receipt");
	const counts = await app.evaluate(async ({ webContents }, origin) => {
		const guest = webContents.getAllWebContents().find(w => w.getURL() === origin + "/");
		return guest.executeJavaScript("[window.saved, window.hits]");
	}, origin);
	assert.deepEqual(counts, [1, 1]);
	report.stages.push("image-guided coordinate click");
	assert(!wire.sent.some(m => m.type === "omp_permission"));
	// WebSocket settlement can precede the rendered answer. A group can
	// also switch from Earlier actions to Worked for during the reading pause.
	await page.locator(".messages").getByText(pixelReceipt).last().waitFor();
	const history = page.locator('.execution-summary[aria-expanded="false"]:visible:not(.execution-outgoing *)');
	const tools = page.locator('.execution-tool[data-tool-name="embedded_browser"]');
	const expected = ["Listed tabs", "Read page", "Viewed page", "Filled field", "Clicked element", "Clicked page"];
	const verbs = tools.locator(".execution-verb");
	let labels = await verbs.allInnerTexts();
	// Every click reveals a group or its nested list, never another model request.
	for (let i = 0; i < report.actions.length * 2 && !expected.every(label => labels.includes(label)); i++) {
		await history.first().click();
		labels = await verbs.allInnerTexts();
	}
	assert(labels.every(label => /^[A-Za-z ]+$/.test(label)), "Expected English Web activity");
	for (const label of expected) assert(labels.includes(label), "Missing " + label);
	report.englishLabels = labels;
	if (evidence) {
		await page.locator(".messages").screenshot({ path: join(evidence, model + "-chat.png") });
		const tabs = tools.filter({ has: page.locator(".execution-verb", { hasText: /^Listed tabs$/ }) }).first();
		await tabs.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
		await page.locator(".messages").screenshot({ path: join(evidence, model + "-tabs.png") });
	}
	const row = tools.and(page.locator('[data-tool-state="success"]')).filter({ has: page.locator(".execution-verb", { hasText: /^Read page$/ }) }).first();
	const toggle = row.locator(".execution-line-head .execution-disclosure");
	if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
	await row.locator(".snap-title").waitFor();
	if (evidence) await row.screenshot({ path: join(evidence, model + "-read.png") });
	await toggle.click();
	report.ok = true;
} catch (error) {
	console.error(String(error.message).split("\n")[0].replaceAll(apiKey, "***").replaceAll(relay?.token ?? apiKey, "***").slice(0, 150));
	process.exitCode = 1;
} finally {
	try {
		await app?.close();
	} finally {
		site.closeAllConnections();
		site.close();
		await relay?.close();
		rmSync(root, { recursive: true, force: true });
	}
	Object.assign(report, { requests: relay?.requests, statuses: relay?.statuses });
	console.log(JSON.stringify(report));
	if (reportFd !== undefined) {
		writeFileSync(reportFd, JSON.stringify(report, null, 2));
		closeSync(reportFd);
	}
}
