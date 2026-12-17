import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {CHROME_PATH} from './lib/chrome.mjs';
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openWorkbenchView, workspaceFixture } from "./lib/workbench-navigation.mjs";
const root=mkdtempSync(join(tmpdir(),'pi-fluid-'));
const cwd=join(root,'pi-harness');mkdirSync(cwd);writeFileSync(join(cwd,'README.md'),'# Project\n');
execFileSync('git',['init','-b','main'],{cwd,stdio:'ignore'});
execFileSync('git',['config','user.name','Fixture'],{cwd});execFileSync('git',['config','user.email','fixture@example.com'],{cwd});
writeFileSync(join(cwd,'sample.ts'),'export const ready = true;\n');
writeFileSync(join(cwd,'README.md'),'# Project guide\n\n这是一份用于检查阅读布局的文档。\n\n## Installation\n\nRun the setup command and verify the service status.\n\n```bash\nnpm run build\n```\n\n## Configuration\n\n| Setting | Description |\n| --- | --- |\n| workspace | Local project directory |\n');
execFileSync('git',['add','.'],{cwd});execFileSync('git',['commit','-m','fixture'],{cwd,stdio:'ignore'});
writeFileSync(join(cwd,'sample.ts'),'export const ready = false;\n');
let server,browser;
try {
	server = await startIsolatedHarness({ env: workspaceFixture(join(root, "data"), [cwd]) });
	browser=await chromium.launch({executablePath:CHROME_PATH});
	mkdirSync('tests/scratch',{recursive:true});
	const page=await browser.newPage({viewport:{width:1440,height:960}});
	page.setDefaultTimeout(13000);const errors=[];page.on('pageerror',e=>errors.push(String(e)));
	await page.goto(`http://127.0.0.1:${server.port}`);

	await page.locator('.project-item.active').waitFor();
	for(const [label,selector] of [['终端','.terminal-view'],['节点','.node-workbench'],['Review','.changes-panel']]) {
		await openWorkbenchView(page, { "终端": "terminal", "节点": "nodes", Review: "review" }[label]);
		await page.locator(selector).waitFor();
		if(label==='Review') { await page.locator('.changes-toolbar').getByRole('button', {name:/^(文件列表|File list)$/}).click();await page.locator(".changes-diffs").getByText("export const ready = false;", { exact: false }).first().waitFor(); }
		await sleep(500);
		for(const width of [1440,1024,768,375]) {
			await page.setViewportSize({width,height:900});
			for(const theme of ['light','dark']) {
				await page.evaluate(theme=>document.documentElement.dataset.appearance=theme,theme);await sleep(350);
				if(label==='节点') {
					const layout=await page.locator('.layout').boundingBox(),nodes=await page.locator(selector).boundingBox();
					assert(Math.abs(nodes.width-layout.width)<=1, 'Nodes uses the entire workspace width');
					assert.equal(await page.locator('.layout > .drawer-right:visible, .layout > .resize-right:visible, .workspace-files-toggle:visible').count(),0,'Nodes has no project files');
				}
				if(label==='Review' && width===375) {
					const list=await page.locator('.changes-files').boundingBox(),diff=await page.locator('.changes-diffs').boundingBox();
					assert(diff.y>=list.y+list.height-1,'mobile diff follows file list');assert(diff.width>=width-4,'diff uses available width');
				}
				await page.screenshot({path:`tests/scratch/workbench-${label}-${width}-${theme}.png`});
				assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'document overflow');
			}
		}
		await page.setViewportSize({width:1440,height:900});
	}
	await openWorkbenchView(page, "chat");
	await page.locator('.workspace-files-toggle').click();
	await page.locator('[data-tree-node="README.md"]').click();
	await page.locator('.wiki-document').waitFor();
	for(const width of [1440,1024,768,375]) {
		await page.setViewportSize({width,height:900});
		for(const theme of ['light','dark']) {
			await page.evaluate(theme=>document.documentElement.dataset.appearance=theme,theme);await sleep(350);
			await page.screenshot({path:`tests/scratch/workbench-wiki-${width}-${theme}.png`});
			assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
		}
	}
	const dialog = page.locator(".wiki-document-dialog[open]");
	await dialog.locator(".wiki-modal-header > button").last().click();
	await dialog.waitFor({ state: "detached" });
	await page.keyboard.press('Control+k');
	await page.locator('.gs-input-row input').fill('README');
	await page.locator('.gs-item',{hasText:'README.md'}).click();
	await page.locator('.wiki-document').waitFor();
	const assistant = dialog.locator(".wiki-agent-chat");
	await assistant.waitFor({ state: "hidden" });
	assert(await dialog.evaluate(el => el.querySelector(".wiki-document").contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2))), "document is accessible at mobile width");
	assert.equal(await dialog.locator(".wiki-agent-toggle").getAttribute("aria-expanded"), "false");
	await page.screenshot({path:'tests/scratch/workbench-wiki-mobile-reading.png'});
	await dialog.locator(".wiki-agent-toggle").click();
	await assistant.waitFor();
	await assistant.locator(".inputbar textarea").waitFor();
	await page.keyboard.press("Escape");
	await assistant.waitFor({ state: "hidden" });
	await dialog.waitFor();
	assert.deepEqual(errors,[]);
	console.log('PASS workbench layouts: terminal, nodes and Git at 375/768/1024/1440 light/dark');
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
