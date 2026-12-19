import { projectedPi } from "./lib/pi-snapshot-browser.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import assert from 'node:assert/strict';
import { startIsolatedHarness } from './lib/isolated-server.mjs';
import { openPanelShortcut, checkBrowserExpansion, openWorkbenchView } from './lib/workbench-navigation.mjs';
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
					Object.assign(message.state, projectedPi(message.state, {
						todos: Array.from({ length: 5 }, (_, i) => ({
							phase: 'Implement service', text: 'Step ' + (i + 1), status: i === 0 ? 'completed' : i === 1 ? 'in_progress' : 'pending',
						})),
					}));
				}
				if (message.type === 'git_branch') message.notRepo = false;
				if (message.type === 'scm_data' && message.kind === 'status') Object.assign(message, { ok: true, notRepo: false, files: Array.from({ length: changeCount }, (_, i) => ({ path: `changed-${i}.ts`, x: ' ', y: 'M' })) });
				route.send(JSON.stringify(message));
			});
		});
		await page.addInitScript(platform => {
			const tabs = Array.from({ length: 8 }, (_, index) => ({
				id: index + 1, title: `Reference page with a long title ${index + 1}`, url: `https://example.invalid/${index + 1}`,
			}));
			let notify, revision = 0;
			window.electronAPI = {
				platform, windowAction() {}, onWindowState() { return () => {}; },
				async browser(action) {
					const result = { tabs, active: tabs.length, revision: ++revision };
					if (action === "reload") {
						// A completed page notification can beat the loading result
						// of the IPC call that started this navigation.
						notify({ ...result, revision: ++revision, tabs: tabs.map(tab => ({ ...tab, title: "Recovered" })) });
						return { ...result, tabs: tabs.map(tab => ({ ...tab, loading: true })) };
					}
					return result;
				},
				onBrowser(callback) { notify = callback; return () => { notify = undefined; }; },
			};
			localStorage.setItem('pi-left-collapsed', 'true');
		}, platform);
		for (const width of [800, 1000, 900, 1500]) {
			await page.setViewportSize({ width, height: 850 });
			await page.goto(`http://127.0.0.1:${port}`);
			await page.locator('.unified-nav .nav-settings').waitFor();
			await page.locator('.tab-change-count', { hasText: String(changeCount) }).waitFor({ state: 'attached' });
			await page.keyboard.press('Escape');
			await page.locator('.unified-nav button.active').waitFor();
			assert.equal(await page.locator('.topbar').evaluate(el => el.getBoundingClientRect().height), 48);
			assert.equal(await page.locator('.topbar').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'drag', 'restored desktop windows retain a continuous titlebar drag region');
			assert.equal(await page.locator('.conversation-title-button').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'no-drag', 'session selector remains clickable');
			assert.equal(await page.locator('.topbar-actions').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'drag', 'toolbar gaps remain draggable');
			assert.equal(await page.locator('.unified-nav .nav-settings').evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'no-drag', 'titlebar settings stay clickable');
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
			assert.equal(await page.locator('.header-task-progress').count(), 0, 'task progress stays in the task panel');
			const nav = page.locator('.unified-nav');
			assert.deepEqual(await nav.evaluate(el => {
				const style = getComputedStyle(el);
				return [style.borderTopWidth, style.backgroundColor];
			}), ['0px', 'rgba(0, 0, 0, 0)'], 'navigation sits directly on the titlebar');
			assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
			const visibleLabels = nav.locator('.nav-label:visible');
			const labelCount = await visibleLabels.count();
			assert(labelCount === 0 || labelCount === 2, 'tool labels never crowd out the project and session');
			if (width === 1500) {
				assert.deepEqual(await visibleLabels.allTextContents(), ['对话', 'Review']);
				assert.deepEqual(await nav.locator('[data-nav-id]:visible').evaluateAll(buttons => buttons.map(b => b.dataset.navId)),
					['chat', 'terminal', 'review', 'nodes', 'browser', 'trace']);
				await nav.locator('.nav-more').click();
				assert.deepEqual(await nav.locator('.nav-menu-label').allTextContents(), ['知识库', '小记', 'Playground', '插件', 'Skills']);
				await page.keyboard.press('Escape');
				assert.equal(await nav.locator('[data-nav-id=review] .tab-change-count:visible').textContent(), String(changeCount));
				const git = nav.getByRole('button', { name: 'Review', exact: true });
				assert.equal(await git.evaluate(el => document.getElementById(el.getAttribute('aria-describedby')).textContent), `改动 ${changeCount}`);
			}
			if (width === 800) {
				assert.equal(labelCount, 0);
				await nav.locator('[data-nav-id=terminal]').focus();
				await page.keyboard.press('Tab');
				const git = nav.getByRole('button', { name: 'Review', exact: true });
				assert(await git.evaluate(el => el === document.activeElement && getComputedStyle(el, '::after').visibility === 'visible'), 'keyboard focus reveals the icon label');
			}
			assert.equal(await page.locator('.project-panel-toggle').evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
			assert.equal(await page.locator('.topbar-actions > .panel-toggle').count(), 0);
			assert.equal((await page.locator('.project-panel-toggle').boundingBox()).x, 92);
			if (await page.locator('.unified-nav [data-nav-id=nodes]').isVisible()) {
				const nodes = await page.locator('.unified-nav [data-nav-id=nodes]').boundingBox();
				const tabs = await page.locator('.unified-nav').boundingBox();
				assert(nodes.x >= tabs.x && nodes.x + nodes.width <= tabs.x + tabs.width + 1, 'nodes icon and label must be fully visible without scrolling');
			}
			for (const view of ['chat', 'nodes']) {
				if (view === 'nodes') {
					const nodeButton = page.locator('.unified-nav [data-nav-id=nodes]');
					if (await nodeButton.isVisible()) await nodeButton.click();
					else { await page.locator('.unified-nav .nav-more').click(); await page.locator('.unified-nav .dd-menu button').filter({ hasText: '节点' }).click(); }
				}
				const actions = await page.locator('.topbar-actions').boundingBox();
				const controls = await page.locator('.desktop-window-controls').count() ? await page.locator('.desktop-window-controls').boundingBox() : null;
				await page.locator('.topbar').screenshot({ path: `tests/scratch/toolbar-${platform}-${width}-${view}.png` });
				assert(actions.x + actions.width <= width + 1, `${platform}/${width}/${view}: toolbar overflows the window`);
				if (platform === 'win32') {
					assert.deepEqual(controls, { x: 13, y: 10, width: 72, height: 28 });
					assert(actions.x >= controls.x + controls.width, `${width}/${view}: toolbar clears caption buttons`);
				}
				const titleButton = await page.locator('.conversation-title-button').count() ? await page.locator('.conversation-title-button').boundingBox() : null;
				const location = titleButton ?? await page.locator('.header-location').boundingBox();
				assert(location.x + location.width <= actions.x + 1, `${platform}/${width}/${view}: conversation title overlaps tabs`);
				const settings = nav.locator('.nav-settings');
				assert.equal(await nav.locator('.workspace-files-toggle').isVisible(), view !== 'nodes');
				if (view === 'nodes') {
					assert(await page.locator('.unified-nav [data-nav-id=nodes]').isVisible(), 'secondary navigation stays available in nodes');
					continue;
				}
				const box = await settings.boundingBox();
				const hit = await settings.evaluate(el => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); });
				assert(hit && box.width >= 32, `${platform}/${width}/${view}: settings trigger is clipped or covered`);

			}
			await page.locator('.unified-nav [data-nav-id=chat]').click();
			await page.locator('.unified-nav button.active').waitFor();
			const tasks = nav.locator('.workspace-tasks-toggle');
			assert.equal(await tasks.getAttribute('aria-label'), '任务');
			assert.equal(await tasks.getAttribute('aria-expanded'), 'false');
			assert.equal(await nav.locator('.workspace-files-toggle').getAttribute('aria-expanded'), 'false');
			assert.equal(await page.locator('.right-panel-tabs, .drawer-right .activity-panel').count(), 0);
			assert(await page.locator('.activity-panel').isHidden());
			const filesOverlay = await page.locator('.drawer-right[data-fluid-drawer=overlay]').count();
			const docked = !filesOverlay;
			await nav.locator('.workspace-files-toggle').click();
			await page.locator('.panel-right .tree-root').waitFor();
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
			if (filesOverlay) await page.locator('.drawer-right.open .fluid-drawer-close').click();
			await tasks.click();
			await page.locator('.activity-panel:visible').waitFor();
			if (docked) assert.equal(await page.locator('.workspace-tasks .pane-toggle').count(), 0);
			else assert.equal(await tasks.getAttribute('aria-expanded'), 'true');
			assert.equal(await page.locator('.pi-todo-list [data-step]').count(), 5);
			assert(await page.locator(docked ? '.workspace-tasks .activity-panel' : '.drawer-tasks.open .activity-panel').isVisible());
			await page.locator('.right-files-pane [role=tree]').waitFor({ state: 'hidden' });
			if (!docked) await page.locator('.drawer-tasks.open .fluid-drawer-close').click();
			assert.equal(await page.locator('.tree-filter, .tree-modified-count').count(), 0);
			if (width === 1500) {
				const files = page.locator('.workspace-file-panel .pane-toggle');
				assert.equal(await files.getAttribute('aria-expanded'), 'true');
				assert.equal(await nav.locator('.workspace-files-toggle').getAttribute('aria-expanded'), 'false');
				await openPanelShortcut(page, 'files');
				await page.locator('.tree-root:focus').waitFor();
				assert(await page.locator('.pi-todo-list').isHidden());
				changeCount++;
				socket.send(JSON.stringify({ type: 'scm_changed' }));
				await page.locator('.tab-change-count', { hasText: String(changeCount) }).waitFor();
				await page.keyboard.press('Escape');
				await page.locator('.unified-nav button.active').waitFor();
				await openPanelShortcut(page, 'files');
				await page.locator('.panel-right').waitFor({ state: 'visible' });
				assert.equal(await page.locator('.tree-filter, .tree-modified-count').count(), 0);
				await page.locator('.project-panel-toggle').click();
				assert.equal((await page.locator('.project-panel-toggle').boundingBox()).x, 92);
				const brand = page.locator('.compact-brand');
				await brand.waitFor({ state: 'visible' });
				assert.equal(await brand.evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region')), 'drag', 'current sidebar brand is draggable');
				const brandBox = await brand.boundingBox(), navBox = await page.locator('.compact-navigation .global-navigation').boundingBox();
				assert.equal(brandBox.y, navBox.y, 'brand drag region includes top padding');
				assert.equal(brandBox.x, navBox.x, 'brand drag region includes side padding');
				assert(brandBox.width >= navBox.width - 1, 'brand drag region spans sidebar width');
				// Tasks still open independently when project navigation is folded.
				if (await page.locator('.project-panel-toggle').getAttribute('aria-expanded') === 'false') {
					await tasks.click();
					await page.locator('.workspace-tasks.open [data-section=todos]:focus').waitFor();
					assert(await page.locator('.drawer-right .tree-root').isHidden());
					await page.keyboard.press('Escape');
					await page.locator('.workspace-tasks-toggle:focus').waitFor();
					await page.locator('.project-panel-toggle').click();
					assert(await page.locator('.activity-panel').isHidden());
				}
				await page.screenshot({ path: `tests/scratch/toolbar-${platform}-expanded.png` });
			}
		}
		await page.setViewportSize({ width: 1193, height: 850 });
		assert.equal(await page.locator('.conversation-title-button').innerText(), '当前会话');
		assert.equal(await page.locator('.header-project').innerText(), data.split(/[\\/]/).at(-1));
		await page.locator('.topbar').screenshot({ path: `tests/scratch/toolbar-${platform}-crowded.png` });
		await openPanelShortcut(page, 'tasks');
		assert(await page.locator('.activity-panel h2').filter({ hasText: '任务' }).isVisible(), 'task progress remains accessible');
		await page.locator('.workspace-tasks-toggle').click();
		await page.locator('.topbar-more .chip').click();
		await page.locator('.workspace-settings-menu').screenshot({ path: `tests/scratch/settings-menu-${platform}.png` });
		await page.locator('.sound-menu-summary').click();
		await page.locator('.sound-master input').waitFor({ state: 'visible' });
		await page.locator('.sound-menu-summary').click();
		await page.locator('.dd-menu').getByRole('button', { name: '所有设置', exact: true }).click();
		await page.locator('.settings-tab', { hasText: 'Pi' }).click();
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
				await page.locator('.drawer-tasks.open .activity-panel').waitFor();
				await page.locator('.drawer-tasks.open .fluid-drawer-close').click();
				await page.locator('.drawer-backdrop').waitFor({ state: 'detached' });
			}
			await openWorkbenchView(page, 'browser');
			assert.deepEqual(await page.locator('.unified-nav [aria-current=page]').evaluateAll(items => items.map(item => item.dataset.navId)), ['browser']);
			const panel = page.locator('.embedded-browser');
			await panel.locator('.embedded-tabs .selected').waitFor();
			await panel.locator('.embedded-navigation > button').nth(2).click();
			await panel.locator('.browser-tab[aria-pressed=true][aria-busy=false]').filter({ hasText: 'Recovered' }).waitFor();
			for (const size of [520, 320, 180]) {
				await panel.evaluate((element, width) => { element.style.width = width + 'px'; }, size);
				await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
				assert(await panel.evaluate(element => {
					const strip = element.querySelector('.embedded-tabs').getBoundingClientRect();
					const tab = element.querySelector('.embedded-tabs .selected').getBoundingClientRect();
					return tab.left >= strip.left - 1 && tab.right <= strip.right + 1
						&& element.querySelector('.embedded-tabbar').clientHeight === 40
						&& element.querySelector('.browser-address input').clientWidth >= 90
						&& [...element.querySelectorAll('.embedded-toolbar')].every(bar => bar.scrollWidth <= bar.clientWidth);
				}), `${platform}/${size}: active tab and address stay usable without toolbar overflow`);
			}
			await panel.evaluate(element => element.style.removeProperty('width'));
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
				const controls = el.querySelectorAll(':scope > button, :scope > .dropdown > button, .nav-settings');
				return [...controls].filter(button => button.getClientRects().length).every(button => {
					const b = button.getBoundingClientRect();
					return b.left >= host.left - 1 && b.right <= host.right + 1 && b.width >= minSize && b.height >= minSize;
				});
			}, hasTouch ? 44 : 32), `${lang}/${width} navigation fits with full hit targets`);
		};
		await nav.locator('[data-nav-id=chat]').waitFor();
		await page.evaluate(() => document.fonts.ready);
		await resize(1600);
		assert.deepEqual(await nav.locator('.nav-label:visible').allTextContents(), [lang === 'en' ? 'Chat' : '对话', 'Review']);
		assert.equal(await nav.locator('.nav-settings .nav-label').innerText(), lang === 'en' ? 'Settings' : '设置');
		assert.equal(await nav.locator('.workspace-files-toggle, .workspace-tasks-toggle').count(), 2);
		assert(await more.isVisible());
		assert((await nav.boundingBox()).width < 490, 'compact controls leave titlebar space for long names');
		await resize(900);
		await resize(700);
		assert.equal(await nav.locator('.nav-label:visible').count(), 0);
		assert.deepEqual(await nav.locator('[data-nav-id]:visible').evaluateAll(items => items.map(item => item.dataset.navId)),
			['chat', 'terminal', 'review', 'nodes', 'trace'], 'shortcuts survive the loss of their text labels');
		await resize(390);
		await resize(320);
		const tasks = nav.locator('.workspace-tasks-toggle');
		await tasks.click({ trial: true });
		await files.click({ trial: true });
		const settings = nav.getByRole('button', { name: lang === 'en' ? 'Settings' : '设置', exact: true });
		await settings.press('ArrowDown');
		await nav.locator('.workspace-settings-menu .dd-item:focus').waitFor();
		const settingsBox = await nav.locator('.workspace-settings-menu').boundingBox();
		assert(settingsBox.x >= 0 && settingsBox.x + settingsBox.width <= 320 && settingsBox.y + settingsBox.height <= 800);
		await page.keyboard.press('Escape');
		assert(await settings.evaluate(el => document.activeElement === el), 'Escape returns to Settings');
		assert.equal(await page.locator('.topbar :is(.panel-toggle, .project-panel-toggle):visible').count(), 1);
		assert.equal(await files.getAttribute('aria-label'), lang === 'en' ? 'Files' : '文件');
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
		await resize(1440);
		assert(await menu.isVisible(), 'More remains available on wide screens');
		assert.deepEqual(await nav.locator('.nav-menu-label').allTextContents(),
			lang === 'en' ? ['Knowledge library', 'Notes', 'Playground', 'Plugins', 'Skills'] : ['知识库', '小记', 'Playground', '插件', 'Skills']);
		await page.keyboard.press('Escape');
		assert(await more.evaluate(el => el === document.activeElement), 'focus returns to More after resizing');
		assert(await nav.locator('[data-nav-id=nodes][aria-current=page]').isVisible());
		await page.close();
	}
	console.log('PASS Windows/macOS toolbar, browser and touch overflow, settings, focus and drawer buttons at 320–1600px');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
