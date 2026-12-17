import { captureClipboard, openTool } from "./lib/chat-actions.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
/** Standalone design acceptance: real backend/tree, deterministic model-free transcript. */
import assert from 'node:assert/strict';
import { execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {CHROME_PATH} from './lib/chrome.mjs';
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { workspaceFixture } from "./lib/workbench-navigation.mjs";
const root=mkdtempSync(join(tmpdir(),'workspace-design-'));
const cwd=join(root,'youwei-trading-agent');mkdirSync(cwd);
for(const path of ['.assets','.scratch/trading-agent-cockpit','.scratch/us-stock-research','docs'])mkdirSync(join(cwd,path),{recursive:true});
writeFileSync(join(cwd,'AGENTS.md'),'# Workspace\n\n| Module | File | Details |\n| --- | --- | --- |\n| Model | `docs/architecture-core.md` | preserved cell content |\n| Globals | `some/very/long/path/to/a/module.ts` | more contents |\n');writeFileSync(join(cwd,'CONTEXT.md'),'# Context\n');
writeFileSync(join(cwd,'docs/note.md'),'# Nested note\n');
mkdirSync(join(cwd,'docs/research'),{recursive:true});
writeFileSync(join(cwd,'docs/research/llm-gateway-options.md'),Array.from({length:30},(_,i)=>`Gateway paragraph ${i+1}`).join('\n\n'));
writeFileSync(join(cwd,'.scratch/us-stock-research/spec.md'),'# Spec\n');
execFileSync('git',['init','-q'],{cwd});execFileSync('git',['add','.'],{cwd});
execFileSync('git',['-c','user.name=UI test','-c','user.email=ui@example.test','commit','-qm','fixture'],{cwd});
for(const path of ['CONTEXT.md','docs/note.md','.scratch/us-stock-research/spec.md'])writeFileSync(join(cwd,path),'# Modified\n');
const lines=['CONTEXT.md','docs/adr/0001-embed-pi-sdk.md','docs/adr/0002-preserve-research-versions.md','docs/agents/domain.md','docs/agents/triage-labels.md','docs/agents/issue-tracker.md','.scratch/trading-agent-cockpit/data-source-research.md','.scratch/us-stock-research/spec.md',...Array.from({length:9},(_,i)=>`.scratch/us-stock-research/issues/${i}.md`)];
const command='ls ~/projects/youwei-knowledge-base/ 2>/dev/null | head; echo "---"; find ~/projects/youwei-trading-agent -type f -not -name ".DS_Store" | head -30; echo "---NEWEST---"; find … -exec stat -f "%Sm %N" -t "%m-%d %H:%M" {} \\; | sort -r | head -8';
const timestamp=new Date('2026-09-24T07:58:00+08:00').getTime();
const messages=[
...Array.from({length:3},(_,i)=>({id:`goal-${i}`,role:'user',content:[{type:'text',text:'【目标已设定】\n\n把首页标题改为 Goal Buddy\n\n请现在开始实现这个目标。'}]})),
{id:'user',role:'user',timestamp,content:[{type:'text',text:'审查一下最近的代码改动请求，先看看项目里都有哪些文件，最近改了什么。'}]},
{id:'assistant-tool',role:'assistant',model:'glm-5.3',timestamp,content:[{type:'thinking',thinking:'先检查目录与最近修改，再核对项目约束。',durationMs:3000},{type:'toolCall',id:'bash-design',name:'bash',argumentsText:JSON.stringify({command})}]},
{id:'result',role:'toolResult',toolCallId:'bash-design',toolName:'bash',isError:false,content:[{type:'text',text:lines.join('\n')+'\n'}]},
{id:'assistant',role:'assistant',model:'glm-5.3',timestamp,usage:{input:7500,output:1000,cacheRead:86000,cacheWrite:6500},content:[{type:'thinking',thinking:'Confirmed: the workspace contains only docs — no code at all.'},{type:'text',text:'这个仓库目前**只有文档，没有代码**。最近的改动集中在 `.scratch/us-stock-research/issues/`，共 8 个 issue 草稿，另外有两份 ADR。要我逐个审查这些 issue 吗？'}]},
];
let server,browser;
try{
server = await startIsolatedHarness({ env: workspaceFixture(join(root, "data"), [cwd]) });
browser=await chromium.launch({executablePath:CHROME_PATH});
const context=await browser.newContext({viewport:{width:1600,height:1000}});
const page=await context.newPage();page.setDefaultTimeout(13000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
const sent=[];
await page.routeWebSocket('**/ws',route=>{
const upstream=route.connectToServer();
route.onMessage(wire=>{const message=JSON.parse(wire.toString());sent.push(message);if(message.type==='prompt')throw Error('No model requests allowed');upstream.send(wire)});
upstream.onMessage(wire=>{
const message=JSON.parse(wire.toString());
if(message.type==='snapshot'){
Object.assign(message.state,{messages,omp: projectedOmp(message.state),model:{id:'glm-5.3',name:'GLM 5.3',provider:'volc-glm'},thinkingLevel:'minimal',availableThinkingLevels:['off','minimal','low','medium','high']});
message.state.stats.contextUsage={tokens:17300,contextWindow:1000000,percent:1.73};
message.state.stats.tokens={input:7500,output:1000,cacheRead:86000,cacheWrite:6500,total:101000};
message.state.stats.contextParts={system:1800,tools:5200,conversation:9300,attachments:1000};
message.state.cwdEvents=[{cwd,timestamp:Date.now()}];
}
if(message.type==='projects')message.projects=[{path:'/',lastUsed:1,firstAdded:1,conversationCount:1},{path:join(root,'recent'),lastUsed:100,firstAdded:100,conversationCount:1},{path:cwd,lastUsed:50,firstAdded:50,conversationCount:1}];
if(message.type==='settings_state')Object.assign(message.settings??message,{toolsWrap:true,thinkingWrap:false});
if(message.type!=='snapshot_delta')route.send(JSON.stringify(message));
});
});
await page.goto(`http://127.0.0.1:${server.port}`);

await page.locator('.project-item.active').waitFor();
const commandRow = await openTool(page, 'bash-design');
await page.locator('.cwd-event').waitFor();
assert((await page.locator('.cwd-event').textContent()).includes(cwd));
assert.equal(await page.locator('.notice',{hasText:'已切换到工作目录'}).count(),0);
assert.equal(await page.locator('.project-item.active .project-name').textContent(),'youwei-trading-agent');
await page.locator(".workspace-files-toggle").click();
await page.locator(".tree-hidden-summary").click();
await page.locator('[data-tree-node=".scratch"]').click();
await page.locator('.file-dir-main',{hasText:'us-stock-research'}).waitFor();
await page.locator(".tree-hidden-summary").click();
assert.equal(await page.locator('[data-tree-node=".assets"]').count(), 0);
assert.equal(await page.locator('[data-tree-node=".scratch"]').count(), 0);
await page.locator(".tree-hidden-summary").click();
assert.equal(await page.locator(".tree-hidden-summary").getAttribute("aria-expanded"), "true");
await page.locator('[data-tree-node=".scratch"]').waitFor();
assert(await page.locator('.file-name-text',{hasText:'AGENTS.md'}).isVisible());
await page.locator('.file-dir-main',{hasText:'docs'}).click();
await page.locator('.file-name-text',{hasText:'note.md'}).waitFor();
await page.locator('.file-dir-main',{hasText:'docs'}).focus();
await page.keyboard.press('ArrowLeft');
assert.equal(await page.locator('.file-name-text',{hasText:'note.md'}).count(),0);
assert.equal(await page.locator('.bash-output-line').count(),8);
await page.locator('.bash-output-gap-button').click();
assert.equal(await page.locator('.bash-output-line').count(),17);
const copied = await captureClipboard(page);
await commandRow.getByRole('button',{name:'复制命令',exact:true}).click();
assert.equal(await copied(),command);
await page.locator('.unified-nav .nav-settings').click();
await page.locator('.unified-nav .workspace-settings-menu').waitFor();
await page.keyboard.press('Escape');
const geometry=await page.evaluate(()=>{
	const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}};
	return {left:box('.drawer-left'),right:box('.drawer-right'),header:box('.topbar'),composer:box('.inputbox'),font:getComputedStyle(document.body).fontFamily};
});
assert.equal(geometry.header.h,48);
assert(geometry.left.w>=220 && geometry.right.w>=240);
assert(geometry.composer.w===840,JSON.stringify(geometry));
assert(geometry.font.includes('Inter'));
assert.equal(await page.locator('.goal-event:not(.cwd-event)').count(),1);
assert.equal(await page.locator('.goal-event-count').textContent(),'×3');
assert.equal((await page.locator('.design-workspace > .statusbar').boundingBox()).width,1600);
await page.locator('.messages').evaluate(e=>e.scrollTop=0);
await page.evaluate(()=>document.fonts.ready);
await page.screenshot({path:join(root,'workspace.png')});
// Markdown opens the current document modal and keeps the original composer.
await page.locator('.inputbox textarea').fill('Keep this draft');
await page.locator('.file-name-text',{hasText:'AGENTS.md'}).click();
await page.locator('.wiki-document-dialog .fp-rich-document table').waitFor();
assert.equal(await page.locator('.wiki-agent-chat .inputbox textarea').inputValue(),'Keep this draft');
await page.locator('.wiki-modal-header > button').last().click();
assert.equal(await page.locator('.inputbox textarea').inputValue(),'Keep this draft');
// Collapse the command and its parent before searching outside the preview.
const group = page.locator(".execution-head > .execution-summary");
const row = commandRow.locator(".execution-disclosure");
if (await group.getAttribute("aria-expanded") === "true") {
	if (await row.getAttribute("aria-expanded") === "true") await row.click();
	await group.click();
}
assert.equal(await group.getAttribute("aria-expanded"), "false");
assert.equal(await page.locator(".bash-output-line:visible").count(), 0);
await group.focus();
await page.keyboard.press(process.platform==='darwin'?'Meta+f':'Control+f');
await page.locator('.search-bar input').fill('issue-tracker.md');
await page.locator('.search-count',{hasText:'1/1'}).waitFor();
await page.locator('.execution-output[data-msg-id="result"] pre',{hasText:'issue-tracker.md'}).waitFor();
assert.equal(await group.getAttribute("aria-expanded"), "true");
assert.equal(await row.getAttribute("aria-expanded"), "true");
await page.locator('.search-bar input').fill('issues/8.md');
await page.locator('.execution-output[data-msg-id="result"] pre',{hasText:'issues/8.md'}).waitFor();
await page.waitForFunction(()=>Array.from(CSS.highlights.get('msg-search-active') ?? []).some(range => range.toString()==='issues/8.md'));
await page.keyboard.press('Escape');
for(const width of [1100,900,390]){
	await page.setViewportSize({width,height:900});
	assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`overflow at ${width}`);
	assert(await page.locator('.inputbox textarea').isVisible());
	assert((await page.locator('.input-tools .composer-action.send').first().boundingBox()).width>=28);
}
assert(!sent.some(message=>message.type==='prompt'));
assert.deepEqual(errors,[]);
console.log('PASS classic workspace: project groups, file tree, command output/copy, top-right settings, document docking and responsive composer');
}finally{
	await browser?.close();
	await server?.stop();
	rmSync(root,{recursive:true,force:true,maxRetries:5});
}
