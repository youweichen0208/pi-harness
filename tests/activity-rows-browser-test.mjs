import { profileEnv } from "./lib/omp-profile.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
import assert from 'node:assert/strict';
import { expandWork } from './lib/chat-actions.mjs';
import { chromium, _electron as electron } from 'playwright-core';
import { contrastRatios } from './lib/contrast.mjs';
import { join } from 'node:path';
import { CHROME_PATH } from './lib/chrome.mjs';
import { playgroundFixture } from './lib/playground-fixture.mjs';
const fixture = await playgroundFixture();
let browser;
try {
	let page;
	if (process.argv.includes('--electron')) {
		browser = await electron.launch({ args: ['.', `--user-data-dir=${join(fixture.root, 'profile')}`], env: { ...testEnv(), PI_WEB_CWD: fixture.root, ...profileEnv(join(fixture.root, 'desktop-data')) } });
		for (let attempt = 0; attempt < 200; attempt++) {
			page = browser.windows().find(window => window.url().startsWith('http://127.0.0.1:'));
			if (page) break;
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		assert(page, 'Electron main window loaded');
	} else {
		browser = await chromium.launch({ executablePath: CHROME_PATH });
		page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	}
	const messages = [{ id: 'u', role: 'user', content: [{ type: 'text', text: '检查项目并运行验证' }] }];
	for (const [index, skill] of ['engineering', 'taurus-ops', 'long-skill-name-for-production-diagnostics-and-verification'].entries()) {
		const id = `skill-${index}`, command = `bash-${index}`;
		messages.push({ id: `a-${index}`, role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', skill: { name: skill, path: `/skills/${skill}/SKILL.md` }, argumentsText: JSON.stringify({ path: `/skills/${skill}/SKILL.md` }) }] },
			{ id: `r-${index}`, role: 'toolResult', toolCallId: id, toolName: 'read', content: [{ type: 'text', text: '# Skill\nRead-only skill instructions.' }] },
			{ id: `b-${index}`, role: 'assistant', content: [{ type: 'toolCall', id: command, name: 'bash', argumentsText: '{"command":"echo verified"}' }] },
			{ id: `br-${index}`, role: 'toolResult', toolCallId: command, toolName: 'bash', durationMs: 20, content: [{ type: 'text', text: 'verified' }] });
	}
	messages.push({ id: 'spacing-user', role: 'user', content: [{ type: 'text', text: '检查工具行间距' }] });
	for (const [index, name] of ['bash', 'read', 'bash', 'todo'].entries()) {
		const id = `spacing-${index}`;
		const args = name === 'bash' ? { command: 'echo ok' } : name === 'read' ? { path: '/repo/test_photos.py' } : { op: 'done', phase: 'Review' };
		messages.push({ id: id + '-call', role: 'assistant', content: [{ type: 'toolCall', id, name, argumentsText: JSON.stringify(args) }] },
			{ id: id + '-result', role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text: name === 'todo' ? 'Review completed' : 'ok' }] });
	}
	let base, upstreamSettings;
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		const upstream = route.connectToServer(); upstreamSettings = value => upstream.send(JSON.stringify({ type: "set_settings", toolsWrap: value })); route.onMessage(w => upstream.send(w));
		upstream.onMessage(w => { const m = JSON.parse(String(w)); if (m.type === 'snapshot' || m.type === 'snapshot_delta') { base = { ...base, ...m.state }; route.send(JSON.stringify({ type: 'snapshot', state: { ...base, omp: projectedOmp(base), isStreaming: false, messages, streamingMessage: null } })); } else route.send(w); });
	});
	await page.goto(`${fixture.base}/?token=${fixture.token}`);
	page.setDefaultTimeout(8000);
	const row = id => page.locator('.execution-tool[data-tool-call-id="' + id + '"]');
	const head = id => row(id).locator('.execution-disclosure');
	const skill = head("skill-0"), command = head("bash-0");
	for (const lang of ["zh", "en"]) {
		await page.evaluate(lang => localStorage.setItem("pi-harness:lang", lang), lang);
		await page.reload();
		await page.locator(".execution-summary").first().waitFor();
		assert.deepEqual(await page.locator(".execution-summary").allTextContents(),
			["Used skills, ran commands", "Ran commands, explored files, updated tasks"]);
		await expandWork(page);
		await skill.waitFor();
		assert.equal(await skill.getAttribute("aria-expanded"), "false");
		assert.equal(await command.getAttribute("aria-expanded"), "false");
		for (const width of [1280, 375, 320]) for (const theme of ["light", "dark"]) {
			await page.setViewportSize({ width, height: 900 });
			await page.evaluate(theme => {
				document.documentElement.dataset.appearance = theme;
				document.documentElement.dataset.theme = theme === "dark" ? "graphite" : "warm";
			}, theme);
			await page.mouse.move(1, 1);
			const metrics = await page.locator('[data-tool-call-id^="spacing-"] .execution-verb').evaluateAll(verbs => verbs.map(el => {
				const { x, y, height } = el.getBoundingClientRect();
				const style = getComputedStyle(el);
				return { x, y, height, color: style.color, font: style.fontSize, line: style.lineHeight };
			}));
			assert.equal(metrics.length, 4);
			assert(metrics.every(m => Math.abs(m.x - metrics[0].x) <= 1 && m.color === metrics[0].color), JSON.stringify(metrics));
			assert(metrics.every(m => m.font === "14px" && m.line === "20px"), JSON.stringify(metrics));
			const gaps = metrics.slice(1).map((m, i) => m.y - metrics[i].y - metrics[i].height);
			assert(gaps.every(gap => Math.abs(gap - 12) <= 1), "mixed action spacing " + gaps);
			const a = await skill.boundingBox(), b = await command.boundingBox(), c = await head("skill-1").boundingBox();
			assert(Math.abs(a.x - b.x) < 1 && Math.abs(c.x - a.x) < 1);
			assert(Math.abs(c.y - b.y - b.height - 10) < 1, "skills use the same gap after commands");
			assert.equal(await skill.locator(".execution-verb").evaluate(el => getComputedStyle(el).color), metrics[0].color);
			assert(a.height >= 22 && b.height >= 22);
			const arrow = await row("bash-0").locator(".execution-chevron").boundingBox();
			assert(arrow.x > b.x && arrow.y >= b.y && arrow.y + arrow.height <= b.y + b.height + 1, "inline disclosure");
			await command.hover();
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
			for (const metric of await contrastRatios(page, ".execution-verb")) assert(metric.ratio >= 4.5, JSON.stringify(metric));
			for (const metric of await contrastRatios(page, ".execution-chevron")) assert(metric.ratio >= 3, JSON.stringify(metric));
		}
		const long = head("skill-2");
		assert.equal(await long.locator(".execution-subject").getAttribute("title"), "long-skill-name-for-production-diagnostics-and-verification");
		await long.press("Enter");
		assert.equal(await long.getAttribute("aria-expanded"), "true");
		assert(await row("skill-2").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await row("skill-2").locator(".skill-preview h1").waitFor();
		await command.press("Space");
		assert.equal(await command.getAttribute("aria-expanded"), "true");
	}
	// Explicit preferences apply immediately. User choices take precedence.
	upstreamSettings(true);
	await row("spacing-0").locator(".execution-details").waitFor();
	await row("spacing-1").locator(".execution-details").waitFor();
	upstreamSettings(false);
	await row("spacing-0").locator(".execution-details").waitFor({ state: "hidden" });
	assert.equal(await command.getAttribute("aria-expanded"), "true");
	await page.setViewportSize({ width: 900, height: 900 });
	for (const theme of ["mist", "sage", "oat"]) {
		await page.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
			document.documentElement.dataset.appearance = "light";
			document.documentElement.style.zoom = "2";
		}, theme);
		await page.locator(".execution-summary").first().hover();
		for (const metric of await contrastRatios(page, ".execution-summary")) assert(metric.ratio >= 4.5, JSON.stringify(metric));
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	}
	await page.emulateMedia({ reducedMotion: "reduce" });
	assert.equal(await page.locator(".execution-chevron").first().evaluate(el => getComputedStyle(el).transitionDuration), "0s");
	console.log("PASS activity alignment, rhythm, skills, preference changes, keyboard, themes, both locales, 320px and reduced motion");
} finally { await browser?.close(); await fixture.stop(); }
