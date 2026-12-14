import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import assert from 'node:assert/strict';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
import { checkBrowserExpansion, openWorkbenchView } from './lib/workbench-navigation.mjs';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
const data = mkdtempSync(join(tmpdir(), 'pi-toolbar-'));
let browser, server;
try {
	server = await startIsolatedHarness({ env: { ...profileEnv(data), PI_WEB_CWD: data } });
	const { port } = server;
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	mkdirSync('tests/scratch', { recursive: true });
	const macFileHeaders = new Map();
	for (const platform of ['darwin', 'win32']) {
		const page = await browser.newPage();
		page.setDefaultTimeout(8500);
		let socket, changeCount = 96;
		await page.routeWebSocket('**/ws', route => {
			socket = route;
			const upstream = route.connectToServer();
			route.onMessage(message => upstream.send(message));
			upstream.onMessage(wire => {
				const message = JSON.parse(wire.toString());
				if (message.type === 'snapshot' || message.type === 'snapshot_delta') {
					message.state.omp = projectedOmp(message.state, {
						todos: Array.from({ length: 5 }, (_, i) => ({
							phase: 'Implement service', text: 'Step ' + (i + 1), status: i === 0 ? 'completed' : i === 1 ? 'in_progress' : 'pending',
						})),
					});
				}
				if (message.type === 'git_branch') message.notRepo = false;
				if (message.type === 'scm_data' && message.kind === 'status') Object.assign(message, { ok: true, notRepo: false, files: Array.from({ length: changeCount }, (_, i) => ({ path: `changed-${i}.ts`, x: ' ', y: 'M' })) });
				route.send(JSON.stringify(message));
			});
		});
		await page.addInitScript(platform => {
			window.electronAPI = {
				platform, windowAction() {}, onWindowState() { return () => {}; },
				async browser() { return { tabs: [] }; }, onBrowser() { return () => {}; },
			};
			localStorage.setItem('pi-left-collapsed', 'true');
		}, platform);
		for (const width of [800, 1000, 900, 1500]) {
			await page.setViewportSize({ width, height: 850 });
			await page.goto(`http://127.0.0.1:${port}`);
			await page.locator('.workspace-files-toggle').waitFor();
			await page.locator('.tab-change-count', { hasText: String(changeCount) }).waitFor({ state: 'attached' });
			await page.keyboard.press('Escape');
			await page.locator('.unified-nav button.active').waitFor();
			assert.equal(await page.locator('.topbar').evaluate(el => el.getBoundingClientRect().height), 48);
			assert.equal(await page.locator('.topbar').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'drag', 'restored desktop windows retain a continuous titlebar drag region');
			assert.equal(await page.locator('.conversation-title-button').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'no-drag', 'session selector remains clickable');
			assert.equal(await page.locator('.topbar-actions').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'drag', 'toolbar gaps remain draggable');
			assert.equal(await page.locator('.workspace-files-toggle').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'no-drag', 'titlebar file toggle stays clickable');
			assert.equal(await page.locator('.status-messages').count(), 0);
			assert.equal(await page.evaluate(() => getComputedStyle(document.body).fontSize), '14px');
			assert.equal(await page.locator('.topbar-actions > .icon-btn').count(), 0);
			const input = page.locator('.inputbox textarea'), sendButton = page.locator('.inputbox .btn.send:visible');
			const restingShadow = await page.locator('.inputbox').evaluate(el => getComputedStyle(el).boxShadow);
			assert.notEqual(restingShadow, 'none', 'the composer has a resting shadow');
			assert(await sendButton.isDisabled());
			const disabledColor = await sendButton.evaluate(el => getComputedStyle(el).backgroundColor);
			assert(disabledColor && disabledColor !== 'rgba(0, 0, 0, 0)');
			await input.fill('draft');
			assert.equal(await sendButton.isDisabled(), false);
			await page.waitForFunction(color => [...document.querySelectorAll('.inputbox .btn.send')].filter(el => el.getClientRects().length).every(el => getComputedStyle(el).backgroundColor !== color), disabledColor);
			assert.equal(await page.locator('.inputbox').evaluate(el => getComputedStyle(el).boxShadow), restingShadow, 'focus must not add a glow');
			await input.fill('');
			await page.keyboard.press('Escape');
			assert.equal(await page.locator('.header-task-progress').count(), 0, 'task access lives in the right panel');
			const nav = page.locator('.unified-nav');
			assert.deepEqual(await nav.evaluate(el => {
				const style = getComputedStyle(el);
				return [style.borderTopWidth, style.backgroundColor];
			}), ['0px', 'rgba(0, 0, 0, 0)'], 'navigation sits directly on the titlebar');
			assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
			const visibleLabels = nav.locator('.nav-label:visible');
			const labelCount = await visibleLabels.count();
			assert(labelCount === 0 || labelCount === await nav.locator(':scope > button:visible').count(), 'show or hide all labels together');
			if (width === 1500) {
				assert.deepEqual(await visibleLabels.allTextContents(),
					['对话', '知识库', 'Playground', '小记', '终端', 'Git', '节点', '浏览器', '任务', '文件']);
				assert.equal(await nav.locator('.nav-more').isVisible(), false);
				assert.equal(await nav.locator('[data-nav-id=git] .tab-change-count:visible').textContent(), String(changeCount));
				const git = nav.getByRole('button', { name: 'Git', exact: true });
				assert.equal(await git.evaluate(el => document.getElementById(el.getAttribute('aria-describedby')).textContent), `改动 ${changeCount}`);
			}
			if (width === 800) {
				assert.equal(labelCount, 0);
				await nav.locator('[data-nav-id=terminal]').focus();
				await page.keyboard.press('Tab');
				const git = nav.getByRole('button', { name: 'Git', exact: true });
				assert(await git.evaluate(el => el === document.activeElement && getComputedStyle(el, '::after').visibility === 'visible'), 'keyboard focus reveals the icon label');
			}
			assert.equal(await page.locator('.project-panel-toggle').evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
			assert.equal(await page.locator('.topbar-actions > .panel-toggle').count(), 0);
			if (platform === 'darwin') assert.equal((await page.locator('.project-panel-toggle').boundingBox()).x, 92);
			if (await page.locator('.unified-nav [data-nav-id=nodes]').isVisible()) {
				const nodes = await page.locator('.unified-nav [data-nav-id=nodes]').boundingBox();
				const tabs = await page.locator('.unified-nav').boundingBox();
				assert(nodes.x >= tabs.x && nodes.x + nodes.width <= tabs.x + tabs.width + 1, 'nodes icon and label must be fully visible without scrolling');
			}
			for (const view of ['chat', 'nodes']) {
				if (view === 'nodes') {
					const nodeButton = page.locator('.unified-nav [data-nav-id=nodes]');
					if (await nodeButton.isVisible()) await nodeButton.click();
					else { await page.locator('.unified-nav .chip').click(); await page.locator('.unified-nav .dd-menu button').filter({ hasText: '节点' }).click(); }
				}
				const actions = await page.locator('.topbar-actions').boundingBox();
				const controls = await page.locator('.desktop-window-controls').count() ? await page.locator('.desktop-window-controls').boundingBox() : null;
				await page.locator('.topbar').screenshot({ path: `tests/scratch/toolbar-${platform}-${width}-${view}.png` });
				assert(actions.x + actions.width <= width + 1, `${platform}/${width}/${view}: toolbar overflows the window`);
				if (platform === 'win32') {
					assert(controls && Math.round(controls.x + controls.width) === width, 'Windows caption buttons align right');
					assert(actions.x + actions.width <= controls.x + 1, `${width}/${view}: toolbar clears caption buttons`);
				}
				const titleButton = await page.locator('.conversation-title-button').count() ? await page.locator('.conversation-title-button').boundingBox() : null;
				const location = titleButton ?? await page.locator('.header-location').boundingBox();
				assert(location.x + location.width <= actions.x + 1, `${platform}/${width}/${view}: conversation title overlaps tabs`);
				const files = page.locator('.workspace-files-toggle');
				if (view === 'nodes') {
					assert(await page.locator('.unified-nav [data-nav-id=nodes]').isVisible(), 'secondary navigation stays available in nodes');
					continue;
				}
				const box = await files.boundingBox();
				const hit = await files.evaluate(el => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); });
				assert(hit && box.width >= 32, `${platform}/${width}/${view}: file toggle is clipped or covered`);

			}
			await page.locator('.unified-nav [data-nav-id=chat]').click();
			await page.locator('.unified-nav button.active').waitFor();
			const tasks = nav.locator('.workspace-tasks-toggle');
			await tasks.waitFor();
			assert.equal(await tasks.getAttribute('aria-label'), '任务');
			const docked = await page.locator('.workspace-splitter').isVisible();
			const taskTab = page.locator('.right-panel-tabs [role="tab"]').filter({ hasText: '任务' });
			if (docked) {
				assert.equal(await taskTab.count(), 0);
				assert.equal(await tasks.getAttribute('aria-expanded'), 'true');
				assert(await page.locator('.activity-panel').isVisible());
			} else {
				if (!await page.locator('.drawer-right.open').count()) await nav.locator('.workspace-files-toggle').click();
				await page.locator('.right-panel-tabs [role="tab"]').filter({ hasText: '文件' }).click();
			}
			const fileHeader = page.locator('.right-files-pane:visible > .panel-title');
			const fileMenu = fileHeader.locator('.tree-controls .tree-menu-trigger');
			await fileMenu.click();
			await fileHeader.getByRole('switch').waitFor();
			await fileMenu.click();
			const geometry = await fileHeader.evaluate(el => {
				const style = getComputedStyle(el);
				return {
					padding: style.padding,
					gap: style.gap,
					buttonWidths: [...el.querySelectorAll('.tree-menu-trigger')].map(button => button.getBoundingClientRect().width),
				};
			});
			if (platform === 'darwin') macFileHeaders.set(width, geometry);
			else assert.deepEqual(geometry, macFileHeaders.get(width), `file header matches macOS at ${width}px`);
			if (docked) await tasks.click();
			else await taskTab.click();
			await page.locator('.activity-panel:visible').waitFor();
			assert.equal(await page.locator('.omp-todo-list [data-step]').count(), 5);
			if (docked) assert(await page.locator('.right-files-pane [role=tree]').isVisible());
			else assert.equal(await page.locator('.right-panel-tabs [aria-selected="true"]').textContent(), '任务');
			assert.equal(await page.locator('.tree-filter, .tree-modified-count').count(), 0);
			if (width === 1500) {
				const files = nav.locator('.workspace-files-toggle');
				assert.equal(await files.getAttribute('aria-expanded'), 'true');
				assert.equal(await files.getAttribute('aria-current'), null);
				assert.notEqual(await files.evaluate(el => getComputedStyle(el).backgroundColor),
					await nav.locator('[aria-current="page"]').evaluate(el => getComputedStyle(el).backgroundColor), 'open files and the current page use different indicators');
				await files.click();
				assert.equal(await files.getAttribute('aria-expanded'), 'true');
				await page.locator('.tree-root:focus').waitFor();
				assert(await page.locator('.omp-todo-list').isVisible());
				changeCount++;
				socket.send(JSON.stringify({ type: 'scm_changed' }));
				await page.locator('.tab-change-count', { hasText: String(changeCount) }).waitFor();
				await page.keyboard.press('Escape');
				await page.locator('.unified-nav button.active').waitFor();
				await page.locator('.workspace-files-toggle').click();
				await page.locator('.panel-right').waitFor({ state: 'visible' });
				assert.equal(await page.locator('.tree-filter, .tree-modified-count').count(), 0);
				await page.locator('.project-panel-toggle').click();
				if (platform === 'darwin') assert.equal((await page.locator('.project-panel-toggle').boundingBox()).x, 92);
				const brand = page.locator('.compact-brand');
				await brand.waitFor({ state: 'visible' });
				assert.equal(await brand.evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'drag', 'current sidebar brand is draggable');
				const brandBox = await brand.boundingBox(), navBox = await page.locator('.compact-navigation .global-navigation').boundingBox();
				assert.equal(brandBox.y, navBox.y, 'brand drag region includes top padding');
				assert.equal(brandBox.x, navBox.x, 'brand drag region includes side padding');
				assert(brandBox.width >= navBox.width - 1, 'brand drag region spans sidebar width');
				await page.screenshot({ path: `tests/scratch/toolbar-${platform}-expanded.png` });
			}
		}
		await page.setViewportSize({ width: 1193, height: 850 });
		assert.equal(await page.locator('.conversation-title-button').innerText(), '当前会话');
		assert.equal(await page.locator('.header-location > span, .header-location-separator').count(), 0);
		await page.locator('.topbar').screenshot({ path: `tests/scratch/toolbar-${platform}-crowded.png` });
		assert(await page.locator('.activity-panel h2').filter({ hasText: '任务' }).isVisible(), 'task progress remains accessible');
		await page.locator('.topbar-more .chip').click();
		await page.locator('.workspace-settings-menu').screenshot({ path: `tests/scratch/settings-menu-${platform}.png` });
		await page.locator('.sound-menu-summary').click();
		await page.locator('.sound-master input').waitFor({ state: 'visible' });
		await page.locator('.sound-menu-summary').click();
		await page.locator('.dd-menu').getByRole('button', { name: '所有设置', exact: true }).click();
		await page.locator('.settings-tab', { hasText: 'Oh My Pi' }).click();
		assert.equal(await page.locator('.settings-modal li', { hasText: 'rpiv-todo' }).count(), 0, 'removed bundled todo must not return');
		await page.locator('.settings-tab', { hasText: '系统提示词' }).click();
		await page.locator('.settings-modal pre').waitFor({ state: 'attached' });
		assert.equal(await page.locator('.settings-modal textarea').count(), 0, 'raw native prompt stays read-only; editing starts from a source file');
		await page.locator('.settings-tab', { hasText: '外观' }).click();
		await page.locator('.appearance-panel').waitFor();

		await page.keyboard.press('Escape');
		await page.locator('.settings-modal').waitFor({ state: 'detached' });
		for (const width of [1500, 800]) {
			await page.setViewportSize({ width, height: 850 });
			if (width === 800) {
				await page.locator('.workspace-tasks-toggle').click();
				await page.locator('.drawer-right.open .activity-panel').waitFor();
				await page.locator('.drawer-right.open .fluid-drawer-close').click();
				await page.locator('.drawer-backdrop').waitFor({ state: 'detached' });
			}
			await openWorkbenchView(page, 'browser');
			assert.deepEqual(await page.locator('.unified-nav [aria-current=page]').evaluateAll(items => items.map(item => item.dataset.navId)), ['browser']);
			await checkBrowserExpansion(page);
			await page.locator('.embedded-browser div.embedded-toolbar > button').last().click();
			await page.locator('.embedded-browser').waitFor({ state: 'detached' });
		}
		await page.close();
	}
	for (const [lang, hasTouch] of [['en', false], ['zh', true]]) {
		const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch, reducedMotion: 'reduce' });
		page.setDefaultTimeout(7000);
		await page.addInitScript(lang => {
			localStorage.setItem('pi-harness:lang', lang);
			localStorage.setItem('pi-harness:theme', lang === 'en' ? 'graphite' : 'warm');
		}, lang);
		await page.goto(`http://127.0.0.1:${port}`);
		const nav = page.locator('.unified-nav');
		const more = nav.getByRole('button', { name: lang === 'en' ? 'More' : '更多', exact: true });
		const files = nav.locator('.workspace-files-toggle');
		const menu = nav.locator('.dd-menu');
		const resize = async width => {
			await page.setViewportSize({ width, height: 800 });
			await nav.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
			assert(await nav.evaluate((el, minSize) => {
				const host = el.parentElement.getBoundingClientRect();
				const controls = el.querySelectorAll(':scope > button, :scope > .dropdown > button');
				return [...controls].filter(button => button.getClientRects().length).every(button => {
					const b = button.getBoundingClientRect();
					return b.left >= host.left - 1 && b.right <= host.right + 1 && b.width >= minSize && b.height >= minSize;
				});
			}, hasTouch ? 44 : 32), `${lang}/${width} navigation fits with full hit targets`);
		};
		await nav.locator('[data-nav-id=chat]').waitFor();
		await page.evaluate(() => document.fonts.ready);
		await resize(1440);
		assert.equal(await nav.locator('.nav-label:visible').count(), 9);
		assert.equal(await files.locator('.nav-label').innerText(), lang === 'en' ? 'Files' : '文件');
		const spare = await nav.evaluate(el => el.parentElement.getBoundingClientRect().width - el.getBoundingClientRect().width);
		await resize(1440 - Math.ceil(spare) - 24);
		assert.equal(await nav.locator('.nav-label:visible').count(), 9, 'tighten spacing before dropping labels');
		await resize(600);
		assert.equal(await nav.locator('.nav-label:visible').count(), 0);
		assert.equal(await nav.locator('[data-nav-id]:visible').count(), 8, 'hide labels before hiding any commands');
		await resize(390);
		await resize(320);
		const tasks = nav.locator('.workspace-tasks-toggle');
		await tasks.click({ trial: true });
		await files.click({ trial: true });
		assert.equal(await tasks.getAttribute('aria-label'), lang === 'en' ? 'Tasks' : '任务');
		await more.press('Enter');
		await menu.waitFor();
		const bounds = await menu.boundingBox();
		const trigger = await more.boundingBox();
		assert(bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.y >= 0 && bounds.y + bounds.height <= 800);
		assert(bounds.y >= trigger.y + trigger.height && bounds.y <= trigger.y + trigger.height + 12, 'More stays next to its trigger');
		for (const item of await nav.locator('[data-nav-id][hidden]').all()) {
			const name = await item.getAttribute('aria-label');
			assert(await menu.getByRole('button', { name, exact: true }).isVisible(), `missing menu item for ${name}`);
		}
		await page.keyboard.press('End');
		assert(await menu.locator('button').last().evaluate(el => el === document.activeElement));
		await page.keyboard.press('Escape');
		assert(await more.evaluate(el => el === document.activeElement));
		await more.press('ArrowDown');
		await menu.waitFor();
		await page.keyboard.press('End');
		await page.keyboard.press('Tab');
		await menu.waitFor({ state: 'hidden' });
		assert(await tasks.evaluate(el => el === document.activeElement), 'Tab exits the menu to the pinned task button');
		await page.keyboard.press('Tab');
		assert(await files.evaluate(el => el === document.activeElement), 'Tab reaches the pinned file button');
		await more.press('Enter');
		await menu.waitFor();
		const focusedId = await menu.locator('button:focus .nav-menu-label').getAttribute('data-entry');
		await resize(hasTouch ? 480 : 390);
		assert(await nav.locator(`[data-nav-id="${focusedId}"]`).isVisible());
		assert(await more.evaluate(el => el === document.activeElement), 'when a focused item leaves the menu, More keeps keyboard focus');
		await page.keyboard.press('Escape');
		await resize(320);
		await openWorkbenchView(page, 'nodes');
		await nav.locator('[data-nav-id=nodes][aria-current=page]').waitFor();
		await resize(320);
		await more.press('Enter');
		await menu.waitFor();
		await resize(1280);
		await menu.waitFor({ state: 'hidden' });
		assert.equal(await nav.locator('.nav-label:visible').count(), 9, 'widening restores labels on every entry');
		assert(await nav.locator('[aria-current=page]').evaluate(el => el === document.activeElement), 'focus survives removal of More');
		await page.close();
	}
	console.log('PASS Windows/macOS toolbar, browser and touch overflow, focus and file toggle at 320–1500px');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
