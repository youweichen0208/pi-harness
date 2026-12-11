import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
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
		browser = await electron.launch({ args: ['.', `--user-data-dir=${join(fixture.root, 'profile')}`], env: { ...process.env, PI_WEB_DATA_DIR: join(fixture.root, 'desktop-data'), PI_WEB_CWD: fixture.root, PI_CODING_AGENT_DIR: join(fixture.root, 'desktop-agent') } });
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
	for (const [index, name] of ['bash', 'read', 'bash', 'engineering_todo'].entries()) {
		const id = `spacing-${index}`;
		const args = name === 'bash' ? { command: 'echo ok' } : name === 'read' ? { path: '/repo/test_photos.py' } : { action: 'get' };
		messages.push({ id: id + '-call', role: 'assistant', content: [{ type: 'toolCall', id, name, argumentsText: JSON.stringify(args) }] },
			{ id: id + '-result', role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text: name === 'engineering_todo' ? 'null' : 'ok' }] });
	}
	let base, upstreamSettings;
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		const upstream = route.connectToServer(); upstreamSettings = value => upstream.send(JSON.stringify({ type: "set_settings", toolsWrap: value })); route.onMessage(w => upstream.send(w));
		upstream.onMessage(w => { const m = JSON.parse(String(w)); if (m.type === 'snapshot' || m.type === 'snapshot_delta') { base = { ...base, ...m.state }; route.send(JSON.stringify({ type: 'snapshot', state: { ...base, piConfigured: true, isStreaming: false, messages, streamingMessage: null, taskProgress: null } })); } else route.send(w); });
	});
	await page.goto(`${fixture.base}/?token=${fixture.token}`);
	mkdirSync('tests/scratch/activity-rows', { recursive: true });
	for (const lang of ['zh', 'en']) {
		await page.evaluate(lang => localStorage.setItem('pi-harness:lang', lang), lang); await page.reload();
		const skill = page.locator('.toolcall-skill > button').first(), command = page.locator('.process-group-head').first();
		await skill.waitFor();
		assert.equal(await skill.getAttribute('aria-expanded'), 'false');
		assert.equal(await command.getAttribute('aria-expanded'), 'false');
		for (const width of [1280, 375, 320]) for (const theme of ['light', 'dark']) {
			await page.setViewportSize({ width, height: 900 });
			await page.evaluate(theme => { document.documentElement.dataset.appearance = theme; document.documentElement.dataset.theme = theme === 'dark' ? 'graphite' : 'warm'; }, theme);
			const heads = [
				page.locator('.process-group:has([data-tool-call-id="spacing-0"]) > button'),
				page.locator('.toolcall-read-head:has(code[title="/repo/test_photos.py"])'),
				page.locator('.process-group:has([data-tool-call-id="spacing-2"]) > button'),
				page.locator('[data-tool-call-id="spacing-3"] .change-card-toggle'),
			];
			const read = heads[1];
			if (await read.getAttribute('aria-expanded') === 'true') await read.click();
			const boxes = await Promise.all(heads.map(head => head.boundingBox()));
			const centers = boxes.map(box => box.y + box.height / 2);
			const gaps = centers.slice(1).map((y, i) => y - centers[i]);
			const titles = await Promise.all(heads.map(head => head.locator('.process-group-summary, .toolcall-read-title, .todo-action-label').boundingBox()));
			assert(titles.every(title => Math.abs(title.x - titles[0].x) < 1), `mixed activity titles: ${titles.map(title => title.x)}`);
			assert(gaps.every(gap => Math.abs(gap - 40) < 1), `mixed activity spacing: ${gaps}`);
			const nextSkill = page.locator('.toolcall-skill > button').nth(1);
			const commandBox = await command.boundingBox(), skillBox = await nextSkill.boundingBox();
			assert(Math.abs(skillBox.y - commandBox.y - commandBox.height - 4) < 1, 'skill follows command without extra margin');
			const commandColor = await command.locator('.process-group-summary').evaluate(el => getComputedStyle(el).color);
			assert.equal(await read.locator('.toolcall-read-title > span').evaluate(el => getComputedStyle(el).color), commandColor);
			for (const part of ['span']) {
				assert.equal(await nextSkill.locator('.toolcall-read-title > ' + part).evaluate(el => getComputedStyle(el).color), commandColor);
			}
			await command.hover();
			const [a, b] = await Promise.all([skill.locator('.toolcall-read-title').boundingBox(), command.locator('.process-group-summary').boundingBox()]);
			assert(Math.abs(a.x - b.x) < 1, `skill and command labels align: ${JSON.stringify({a,b,width,theme})}`);
			assert((await skill.boundingBox()).height >= 28);
			assert((await command.boundingBox()).height >= 28);
			const head = await command.boundingBox(), arrow = await command.locator('.process-group-chevron').boundingBox();
			assert(head.x + head.width - arrow.x - arrow.width <= 13, 'chevron is right-aligned');
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
			for (const metric of await contrastRatios(page, '.process-group-summary')) assert(metric.ratio >= 4.5, JSON.stringify(metric));
			for (const metric of await contrastRatios(page, '.process-group-chevron')) assert(metric.ratio >= 3, JSON.stringify(metric));
			await page.screenshot({ path: `tests/scratch/activity-rows/${lang}-${width}-${theme}.png` });
		}
		const long = page.locator('.toolcall-skill > button').last();
		await long.focus(); await long.press('Enter');
		assert.equal(await long.getAttribute('aria-expanded'), 'true');
		assert.equal(await long.locator('code > span').evaluate(el => getComputedStyle(el).whiteSpace), 'normal');
		assert(await long.locator('code').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
		await command.focus(); await command.press('Space');
		assert.equal(await command.getAttribute('aria-expanded'), 'true');
	}
	// Explicit preferences apply to existing grouped commands and individual reads.
	upstreamSettings(true);
	await page.locator('[data-tool-call-id="spacing-0"] .bash-row-body').waitFor();
	await page.locator('.toolcall-read:has(code[title="/repo/test_photos.py"]) .toolcall-body').waitFor();
	upstreamSettings(false);
	await page.locator('[data-tool-call-id="spacing-0"] .bash-row-body').waitFor({ state: 'hidden' });
	await page.setViewportSize({ width: 900, height: 900 });
	for (const theme of ['mist', 'sage', 'oat']) {
		await page.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
			document.documentElement.dataset.appearance = 'light';
			document.documentElement.style.zoom = '2';
		}, theme);
		await page.locator('.process-group-head').first().hover();
		for (const metric of await contrastRatios(page, '.process-group-summary')) assert(metric.ratio >= 4.5, JSON.stringify(metric));
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	}
	await page.emulateMedia({ reducedMotion: 'reduce' });
	assert.equal(await page.locator('.process-group-chevron').first().evaluate(el => getComputedStyle(el).transitionDuration), '0s');
	console.log('PASS activity row alignment, right chevrons, skill disclosure, keyboard, themes, locales, 375px and reduced motion');
} finally { await browser?.close(); await fixture.stop(); }
