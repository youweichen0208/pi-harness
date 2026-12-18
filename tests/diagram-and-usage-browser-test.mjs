// Preserve syntax highlighting, diagram styles and compatibility rendering
// for existing usage records. Provider metadata round trips in model-config-preservation.
import assert from 'node:assert/strict';
import { withSnapshotBrowser } from './lib/pi-snapshot-browser.mjs';

const snippets = { dart: 'void main() { print("hello"); }', nix: '{ pkgs ? import <nixpkgs> {} }: pkgs.mkShell { name = "hello"; }', groovy: 'def greet = "hello"', gradle: 'plugins { id "java" }', javascript: 'const greeting = "hello";' };
const markdown = Object.entries(snippets).map(([language, code]) => `\n\`\`\`${language}\n${code}\n\`\`\`\n`).join('\n') + '\n```mermaid\npie title Cache\n "Read" : 70\n "Write" : 30\n```\n\n```mermaid\nflowchart LR\n A[Start] --> B[Done]\n classDef finished font-weight:bold,stroke-width:3px\n class B finished\n click B unsafeFixture\n```';

await withSnapshotBrowser([['web', 1440, 'zh']], async ({ page, snapshot, base }) => {
	await page.evaluate(() => { window.unsafeFixtureCalled = false; window.unsafeFixture = () => { window.unsafeFixtureCalled = true; }; });
	snapshot({
		messages: [
			{ id: 'fixture-user', role: 'user', content: [{ type: 'text', text: 'Show examples' }] },
			{ id: 'fixture-answer', role: 'assistant', content: [{ type: 'text', text: markdown }] },
		],
		runSettings: { ...base.runSettings, cacheWarming: 'off' },
		stats: {
			tokens: { input: 30, output: 20, cacheRead: 50, cacheWrite: 0, total: 100 },
			contextUsage: { tokens: 100, contextWindow: 1000, percent: 10 }, cost: 0.02, totalMessages: 2,
			cacheWarming: { mode: 'off', state: 'inactive', cost: 0.014 },
		},
	});
	await page.locator('.mermaid-svg svg').nth(1).waitFor({ timeout: 25000 });
	for (const language of Object.keys(snippets)) assert(await page.locator(`code.language-${language} [class*="hljs-"]`).count() > 0, `${language} fence highlights`);
	assert(await page.locator('.mermaid-svg .pieCircle').count() >= 2, 'pie diagram has slices');
	const finished = page.locator('.mermaid-svg .node.finished'); await finished.click();
	assert.equal(await page.evaluate(() => window.unsafeFixtureCalled), false, 'strict diagram cannot execute callbacks');
	assert(await finished.locator('[style*="font-weight:bold"], [style*="stroke-width:3px"]').count() > 0, 'diagram class style rendered');
	assert.equal(await page.locator('.mermaid-svg script, .mermaid-svg [onclick]').count(), 0);
	await page.locator('.mermaid-zoom-dialog').waitFor();
	await page.keyboard.press('Escape');
	await page.locator('.mermaid-zoom-dialog').waitFor({ state: 'hidden' });
	for (const theme of ['light', 'dark']) {
		await page.evaluate(theme => Object.assign(document.documentElement.dataset, { appearance: theme, theme: theme === 'light' ? 'warm' : 'graphite' }), theme);
		await page.setViewportSize({ width: 375, height: 900 });
		await page.locator('.input-tools .dropdown:has(.chip-model) > button:visible').first().click();
		await page.locator('.model-run-settings > summary').click();
		const warming = page.locator('.model-cache-warming select[aria-label="缓存预热 · Pi 配置"]');
		await warming.waitFor();
		assert.equal(await warming.inputValue(), 'off');
		const menuStyle = await page.locator('.dd-menu-model').evaluate(el => ({ opacity: getComputedStyle(el).opacity, color: getComputedStyle(el).color }));
		assert.equal(menuStyle.opacity, '1');
		await page.keyboard.press('Escape');
		for (const width of [320, 375, 390, 480]) {
			await page.setViewportSize({ width, height: 900 });
			await page.locator('.usage-trigger:visible').click();
			await page.getByText('本会话预热费用', { exact: true }).waitFor();
			assert.match(await page.locator('.usage-warming').innerText(), /0\.0140/);
			const usageBox = await page.locator('.usage-popover').boundingBox();
			assert(usageBox && usageBox.x >= 0 && usageBox.x + usageBox.width <= width && usageBox.y >= 0, 'usage detail remains within viewport at ' + width);
			await page.keyboard.press('Escape');
		}
	}
});
console.log('PASS highlighted languages, Mermaid styles, narrow cache and usage views');
