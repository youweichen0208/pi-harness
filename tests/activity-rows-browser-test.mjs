import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { playgroundFixture } from './lib/playground-fixture.mjs';
const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const messages = [{ id: 'u', role: 'user', content: [{ type: 'text', text: '检查项目并运行验证' }] }];
	for (const [index, skill] of ['engineering', 'taurus-ops', 'long-skill-name-for-production-diagnostics-and-verification'].entries()) {
		const id = `skill-${index}`, command = `bash-${index}`;
		messages.push({ id: `a-${index}`, role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', skill: { name: skill, path: `/skills/${skill}/SKILL.md` }, argumentsText: JSON.stringify({ path: `/skills/${skill}/SKILL.md` }) }] },
			{ id: `r-${index}`, role: 'toolResult', toolCallId: id, toolName: 'read', content: [{ type: 'text', text: '# Skill\nRead-only skill instructions.' }] },
			{ id: `b-${index}`, role: 'assistant', content: [{ type: 'toolCall', id: command, name: 'bash', argumentsText: '{"command":"echo verified"}' }] },
			{ id: `br-${index}`, role: 'toolResult', toolCallId: command, toolName: 'bash', durationMs: 20, content: [{ type: 'text', text: 'verified' }] });
	}
	let base;
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		const upstream = route.connectToServer(); route.onMessage(w => upstream.send(w));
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
		for (const width of [1280, 375]) for (const theme of ['light', 'dark']) {
			await page.setViewportSize({ width, height: 900 });
			await page.evaluate(theme => document.documentElement.setAttribute('data-appearance', theme), theme);
			await command.hover();
			const [a, b] = await Promise.all([skill.locator('.toolcall-read-title').boundingBox(), command.locator('.process-group-summary').boundingBox()]);
			assert(Math.abs(a.x - b.x) < 1, `skill and command labels align: ${JSON.stringify({a,b,width,theme})}`);
			assert((await skill.boundingBox()).height >= 44);
			assert((await command.boundingBox()).height >= 44);
			const head = await command.boundingBox(), arrow = await command.locator('.process-group-chevron').boundingBox();
			assert(head.x + head.width - arrow.x - arrow.width <= 9, 'chevron is right-aligned');
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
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
	await page.emulateMedia({ reducedMotion: 'reduce' });
	assert.equal(await page.locator('.process-group-chevron').first().evaluate(el => getComputedStyle(el).transitionDuration), '0s');
	console.log('PASS activity row alignment, right chevrons, skill disclosure, keyboard, themes, locales, 375px and reduced motion');
} finally { await browser?.close(); await fixture.stop(); }
