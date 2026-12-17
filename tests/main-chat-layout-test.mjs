import { openWorkbenchView, workspaceFixture } from "./lib/workbench-navigation.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { contrastRatios } from "./lib/contrast.mjs";
const root = mkdtempSync(join(tmpdir(), 'pi-main-chat-'));
execFileSync('git', ['init', '-q'], { cwd: root });
writeFileSync(join(root, 'example.txt'), 'Preview content\n');
let server, browser;
try {
	// The project heading is only rendered in a selected workspace.
	server = await startIsolatedHarness({ env: workspaceFixture(join(root, "data"), [root]) });
	const { port } = server;
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	mkdirSync('tests/scratch', { recursive: true });
	for (const platform of ['web', 'win32', 'darwin']) {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		const errors = [];
		let socket, snapshot;
		page.on('pageerror', error => errors.push(error.message));
		await page.addInitScript(platform => {
			if (platform !== 'web') window.electronAPI = { platform, windowAction() {}, onWindowState() { return () => {}; } };
			localStorage.setItem('pi-harness:theme-follow', 'false');
		}, platform);
		await page.routeWebSocket('**/ws', route => {
			socket = route;
			const upstream = route.connectToServer();
			route.onMessage(wire => upstream.send(wire));
			upstream.onMessage(wire => {
				const message = JSON.parse(String(wire));
				// Subsequent revisions belong to this test's transcript and task panel.
				if (message.type === 'snapshot_delta' || (message.type === 'snapshot' && snapshot)) return;
				if (message.type === 'snapshot') Object.assign(message.state, { omp: projectedOmp(message.state), messages: [
					{ id: 'user', role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: '检查主聊天页的导航与阅读体验' }] },
					{ id: 'answer', role: 'assistant', timestamp: Date.now(), content: [{ type: 'text', text: '正文保留清晰的层级。\n\n第二段展示中文、English 和 `inline code`，链接为 **http://localhost:5173**。\n\n- 导航入口按窗口宽度收纳\n- 文件预览和草稿保持可用\n\n```js\nconst message = "Hello";\n```' }] },
				] });
				if (message.type === 'plugins') message.plugins = Array.from({ length: 12 }, (_, i) => ({ id: `demo-${i}`, name: `插件 ${i} · ${'长名称'.repeat(8)}`, description: 'layout fixture' }));
				if (message.type === 'snapshot') snapshot = structuredClone(message);
				route.send(JSON.stringify(message));
			});
		});
		page.setDefaultTimeout(8500);
		await page.goto(`http://127.0.0.1:${port}`);
		await page.locator('.msg-assistant').waitFor();
		const boldLink = page.locator('.msg-assistant strong a[href="http://localhost:5173"]');
		await boldLink.waitFor();
		await page.locator('.compact-workspace-trigger > span').waitFor();
		assert.equal(await boldLink.textContent(), 'http://localhost:5173');
		assert.equal(await boldLink.evaluate(el => el.parentElement?.textContent), 'http://localhost:5173');
		for (const theme of ['warm', 'mist', 'sage', 'oat', 'graphite']) {
			await page.evaluate(async value => {
				document.documentElement.dataset.theme = value;
				document.documentElement.dataset.appearance = value === 'graphite' ? 'dark' : 'light';
				const switcher = document.querySelector('.compact-workspace-trigger');
				await Promise.all(switcher.getAnimations().map(animation => animation.finished));
			}, theme);
			for (const selector of ['.msg-assistant strong a', '.compact-workspace-trigger > span']) {
				for (const result of await contrastRatios(page, selector)) assert(result.ratio >= 4.5, `${platform} ${theme} ${selector}: ${JSON.stringify(result)}`);
			}
		}
		await page.evaluate(() => { document.documentElement.dataset.theme = 'warm'; document.documentElement.dataset.appearance = 'light'; });
		const input = page.locator('.inputbox textarea:visible');
		assert.equal((await input.boundingBox()).height, 44, "Two lines of space above the toolbar");
		assert(await page.locator('.workspace-tasks .activity-panel').isHidden() && await page.locator('.right-files-pane').isHidden());
		await input.fill('保留这份草稿');
		// The packaged desktop window has an 800px minimum. Web also supports phones.
		for (const width of [1440, 1280, 1181, 1180, 1100, 1024, 901, 900, 800, ...(platform === 'web' ? [768, 390] : [])]) {
			await page.setViewportSize({ width, height: 900 });
			await page.waitForTimeout(150);
			assert.equal(await page.locator('.drawer-right').getAttribute('data-fluid-drawer'), width <= 900 ? 'overlay' : null);
			if (width === 901) assert((await page.locator('.inputbox').boundingBox()).width >= 360, 'the conversation keeps a useful width at 901px');
			assert.equal(await page.locator('.navigation-more').count(), 0);
			assert.equal(await page.locator('.unified-nav [data-nav-id=knowledge]').count(), 1);
			await page.locator('.unified-nav [data-nav-id=nodes]').waitFor({ state: 'attached' });
			assert.equal(await page.locator('.unified-nav [data-nav-id=chat]').getAttribute('aria-current'), 'page');
			assert.equal(await input.inputValue(), '保留这份草稿');
			const geometry = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, buttons: [...document.querySelectorAll('.unified-nav .nav-settings, .unified-nav .workspace-files-toggle, .desktop-window-controls')].filter(el => el.getClientRects().length).map(el => ({ x: el.getBoundingClientRect().x, right: el.getBoundingClientRect().right })) }));
			assert(geometry.scroll <= width, JSON.stringify(geometry));
			assert(geometry.buttons.every(rect => rect.x >= 0 && rect.right <= width + 1), JSON.stringify(geometry));
			if (platform === 'win32') {
				const controls = await page.locator('.desktop-window-controls').boundingBox();
				const actions = await page.locator('.topbar-actions').boundingBox();
				assert.deepEqual(controls, { x: 13, y: 10, width: 72, height: 28 });
				assert(actions.x >= controls.x + controls.width, `Windows toolbar clears caption buttons at ${width}px`);
			}
			assert(await page.locator('.unified-nav .workspace-files-toggle').isVisible());
			const settings = page.locator('.unified-nav .nav-settings');
			await settings.waitFor();
			const hit = await settings.evaluate(el => {
				const box = el.getBoundingClientRect();
				const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
				return { clickable: el.contains(target), target: target?.outerHTML.slice(0, 125) };
			});
			assert(hit.clickable, `navigation must be clickable on ${platform} at ${width}px: ${hit.target}`);
			for (const appearance of ['light', 'dark']) {
				await page.evaluate(value => document.documentElement.dataset.appearance = value, appearance);
				await page.waitForTimeout(200);
				await page.screenshot({ path: `tests/scratch/main-chat-${platform}-${width}-${appearance}.png` });
			}
			if (width === 900) {
				await page.locator('.workspace-files-toggle').click();
				const drawer = page.locator('.drawer-right.open');
				await drawer.waitFor();
				assert.equal(await page.getByRole('dialog', { name: '文件', exact: true }).count(), 1);
				assert(await drawer.locator('.fluid-drawer-grip > span:first-child').isVisible());
				assert.equal(await drawer.locator('.panel-title > span:first-child').isVisible(), false);
				assert(await drawer.locator('.panel-title .tree-menu-trigger').first().isVisible());
				await drawer.locator('.fluid-drawer-close').click();
				await page.waitForFunction(() => document.querySelector('.drawer-right').inert);
				assert.equal(await input.inputValue(), '保留这份草稿');
			}
		}
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.waitForTimeout(150);
		const chatGeometry = () => page.evaluate(() => {
			const main = document.querySelector('.view-pane:not(.hidden) > .main').getBoundingClientRect();
			const message = document.querySelector('.view-pane:not(.hidden) .msg-assistant').getBoundingClientRect();
			const input = document.querySelector('.view-pane:not(.hidden) .inputbox').getBoundingClientRect();
			return {
				main: { x: main.x, width: main.width },
				message: { x: message.x, width: message.width },
				input: { x: input.x, width: input.width },
			};
		});
		const initialChat = await chatGeometry();
		assert(initialChat.message.width <= 840);
		assert.equal(Math.round(initialChat.message.width), Math.round(initialChat.input.width));
		for (const width of [1920, 2560]) {
			await page.setViewportSize({ width, height: 900 });
			await page.waitForTimeout(150);
			const geometry = await chatGeometry();
			assert.equal(Math.round(geometry.message.width), 840, `chat stops growing at ${width}px`);
			assert.equal(Math.round(geometry.input.width), 840, `composer stops growing at ${width}px`);
			for (const content of [geometry.message, geometry.input]) {
				assert(Math.abs(content.x - geometry.main.x - (geometry.main.width - content.width) / 2) <= 1, `content stays centered at ${width}px`);
			}
		}
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.waitForTimeout(150);
		await openWorkbenchView(page, "terminal");
		await openWorkbenchView(page, "chat");
		assert.equal(await input.inputValue(), '保留这份草稿');
		await page.locator('.workspace-files-toggle').click();
		const handle = page.locator('.resize-right:visible');
		assert.equal(Math.round((await page.locator('.drawer-right').boundingBox()).width), 340);
		const drag = await handle.boundingBox();
		await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
		await page.mouse.down();
		await page.mouse.move(drag.x + drag.width / 2 - 40, drag.y + drag.height / 2);
		await page.mouse.up();
		assert.equal(Math.round((await page.locator('.drawer-right').boundingBox()).width), Math.round(1440 * .25));
		assert.equal(await page.evaluate(() => localStorage.getItem('pi-harness:right-panel-width')), '380');
		await handle.dblclick();
		await handle.focus();
		await page.keyboard.press('ArrowLeft');
		assert.equal(Math.round((await page.locator('.drawer-right').boundingBox()).width), 356);
		await handle.dblclick();
		assert.equal(Math.round((await page.locator('.drawer-right').boundingBox()).width), 340);
		// Make space for the full 520px preference before shrinking to the compact desktop cap.
		await page.setViewportSize({ width: 2560, height: 900 });
		await page.waitForFunction(() => innerWidth === 2560);
		await handle.focus();
		for (let index = 0; index < 16; index++) await page.keyboard.press('ArrowLeft');
		assert.equal(await page.evaluate(() => localStorage.getItem('pi-harness:right-panel-width')), '520');
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.waitForFunction(() => Math.round(document.querySelector('.drawer-right').getBoundingClientRect().width) === Math.round(1280 * .25));
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.waitForFunction(() => Math.round(document.querySelector('.drawer-right').getBoundingClientRect().width) === Math.round(1440 * .25));
		assert.equal(await page.evaluate(() => localStorage.getItem('pi-harness:right-panel-width')), '520');
		await handle.dblclick();
		assert.equal(Math.round((await page.locator('.drawer-right').boundingBox()).width), 340);
		assert.equal(await page.locator('.panel-right .tree-search').evaluate(el => el.getBoundingClientRect().height), 32);
		await openTaskPanel(page, 'zh');
		snapshot.state.omp = projectedOmp(snapshot.state, { todos: [{ phase: '检查布局', text: '验证任务进度', status: 'in_progress' }] });
		snapshot.state.rev += 1;
		socket.send(JSON.stringify(snapshot));
		await page.locator('.activity-panel .omp-todo-list li[data-step=in_progress]').filter({ hasText: '验证任务进度' }).waitFor();
		snapshot.state.omp.activity.todos[0].status = 'completed';
		snapshot.state.rev += 1;
		socket.send(JSON.stringify(snapshot));
		await page.locator('.activity-panel .omp-todo-list li[data-step=completed]').filter({ hasText: '验证任务进度' }).waitFor();
		assert(await page.locator('.right-files-pane [role=tree]').isHidden(), 'Tasks replaces Files');
		await page.locator('.workspace-files-toggle').click();
		const file = page.locator('.file-item.file', { hasText: 'example.txt' });
		assert.equal(await page.locator('.panel-right .file-attach.download, .panel-right .file-attach.ref').count(), 0);
		await file.hover();
		await file.locator('.file-attach.inline').click();
		assert(await page.locator('.inputbar').getByText('example.txt', { exact: false }).count() > 0);
		await page.setViewportSize({ width: 901, height: 900 });
		assert(await page.locator('.inputbar').getByText('example.txt', { exact: false }).count() > 0);
		assert.equal(await input.inputValue(), '保留这份草稿');
		await page.setViewportSize({ width: 1440, height: 900 });
		await file.locator('.file-name').click();
		await page.locator('.fp-embedded').waitFor();
		assert.equal(await input.inputValue(), '保留这份草稿');
		await input.fill(Array(25).fill('多行输入').join('\n'));
		assert((await input.boundingBox()).height <= 230);
		assert(await input.evaluate(el => el.scrollHeight > el.clientHeight));
		await input.fill('保留这份草稿');
		assert.equal(await input.inputValue(), '保留这份草稿');
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('Main chat layout: Web/macOS/Windows, responsive widths, space-aware file drawer, Markdown links, contrast, draft and screenshots passed');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
