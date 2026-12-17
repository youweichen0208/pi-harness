import { expandWork, openTool } from "./lib/chat-actions.mjs";
import { historyFixture } from "./lib/omp-history-fixture.mjs";
import { desktopClientId } from "../electron/client-identity.mjs";
import { electronWindow, disposeElectronFixture } from "./lib/electron-window.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";
import { openWorkbenchView } from "./lib/workbench-navigation.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
/** Standalone design acceptance: real backend/tree, deterministic model-free transcript. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium, _electron as electron} from 'playwright-core';
import {CHROME_PATH} from './lib/chrome.mjs';
import { testEnv } from "./lib/test-env.mjs";
const root=mkdtempSync(join(tmpdir(),'workspace-design-'));
const cwd=join(root,'youwei-trading-agent');mkdirSync(cwd);
for(const path of ['.assets','.scratch/trading-agent-cockpit','.scratch/us-stock-research','docs','src','archive'])mkdirSync(join(cwd,path),{recursive:true});
writeFileSync(join(cwd,'AGENTS.md'),'# Workspace\n\n| Module | File | Details |\n| --- | --- | --- |\n| Model | `docs/architecture-core.md` | preserved cell content |\n| Globals | `some/very/long/path/to/a/module.ts` | more contents |\n');writeFileSync(join(cwd,'CONTEXT.md'),'# Context\n');
writeFileSync(join(cwd,'docs/note.md'),'# Nested note\n');
writeFileSync(join(cwd,'src/problem.ts'),'const value: string = 1;\n');
writeFileSync(join(cwd,'obsolete.txt'),'old content\n');
writeFileSync(join(cwd,'archive/guide.md'),'archived guide\n');
writeFileSync(join(cwd,'.scratch/us-stock-research/spec.md'),'# Spec\n');
execFileSync('git',['init','-q'],{cwd});execFileSync('git',['add','.'],{cwd});
execFileSync('git',['-c','user.name=UI test','-c','user.email=ui@example.test','commit','-qm','fixture'],{cwd});
for(const path of ['CONTEXT.md','docs/note.md','.scratch/us-stock-research/spec.md'])writeFileSync(join(cwd,path),'# Modified\n');
writeFileSync(join(cwd,'added.txt'),'new content\n');
execFileSync('git',['rm','-q','obsolete.txt'],{cwd});
rmSync(join(cwd,'archive'),{recursive:true});
const lines=['CONTEXT.md','docs/adr/0001-embed-pi-sdk.md','docs/adr/0002-preserve-research-versions.md','docs/agents/domain.md','docs/agents/triage-labels.md','docs/agents/issue-tracker.md','.scratch/trading-agent-cockpit/data-source-research.md','.scratch/us-stock-research/spec.md',...Array.from({length:9},(_,i)=>`.scratch/us-stock-research/issues/${i}.md`)];
const command='ls ~/projects/youwei-knowledge-base/ 2>/dev/null | head; echo "---"; find ~/projects/youwei-trading-agent -type f -not -name ".DS_Store" | head -30; echo "---NEWEST---"; find … -exec stat -f "%Sm %N" -t "%m-%d %H:%M" {} \\; | sort -r | head -8';
const timestamp=new Date('2026-09-24T07:58:00+08:00').getTime();
const model = { id: 'fixture', name: 'Fixture', provider: 'fixture' };
const messages=[
...Array.from({length:3},(_,i)=>({id:`goal-${i}`,role:'user',content:[{type:'text',text:'【目标已设定】\n\n把首页标题改为 Goal Buddy\n\n请现在开始实现这个目标。'}]})),
{id:'goal-done',role:'user',content:[{type:'text',text:'✅ 目标已达成并通过审查（第 1 轮）。\n\n目标：把首页标题改为 Goal Buddy\n\n审查通过。\n\n（目标模式已解除，接下来按你的普通指令响应。）'}]},
{id:'user',role:'user',timestamp,content:[{type:'text',text:'审查一下最近的代码改动请求，先看看项目里都有哪些文件，最近改了什么。'}]},
{id:'assistant-tool',role:'assistant',model:model.id,timestamp,content:[{type:'thinking',thinking:'先检查目录与最近修改，再核对项目约束。',durationMs:3000},{type:'toolCall',id:'bash-design',name:'bash',argumentsText:JSON.stringify({command})}]},
{id:'result',role:'toolResult',toolCallId:'bash-design',toolName:'bash',isError:false,content:[{type:'text',text:lines.join('\n')+'\n'}]},
{id:'assistant',role:'assistant',model:model.id,timestamp,content:[{type:'thinking',thinking:'Confirmed: the workspace contains only docs — no code at all.'},{type:'text',text:'这个仓库目前**只有文档，没有代码**。最近的改动集中在 `.scratch/us-stock-research/issues/`，共 8 个 issue 草稿，另外有两份 ADR。要我逐个审查这些 issue 吗？'}]},
];
let server,browser,app;
try{
const clientId = desktopClientId(join(root, "data"));
const history = historyFixture(root, clientId, [{ cwd, title: "Working", messages: [{ role: "user", content: "Working", timestamp: Date.now() }] }]);
writeFileSync(join(history.PI_WEB_DATA_DIR, "project-workspaces.json"), JSON.stringify({revision:1,workspaces:[{id:"current",name:"Workspace",paths:[cwd]}]}));
const env={...testEnv(),PI_WEB_CWD:cwd,...history};
let page;
if(process.argv.includes('--electron')){
app=await electron.launch({args:['.',`--user-data-dir=${join(root,'profile')}`],env});
page=await electronWindow(app);
page.on('dialog',()=>{});
await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1600,1000));
}else{
server=await startIsolatedHarness({env});
browser=await chromium.launch({executablePath:CHROME_PATH});
page=await browser.newPage({viewport:{width:1600,height:1000}});
}
const resize=async(width)=>{if(app)await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setSize(w,900),width);else await page.setViewportSize({width,height:900});await sleep(200)};
const widths=app?[1600,1200,900,640]:[1600,1200,900,390];
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const sent=[], receipts = new Map();
let socket, latestState, availableModels = [];
await page.routeWebSocket('**/ws*',route=>{
socket=route; const upstream=route.connectToServer();
route.onMessage(wire => {
	const message = JSON.parse(wire.toString());
	sent.push(message);
	if (message.type === 'abort') return;
	if (message.type === 'prompt') {
		const { requestId, target } = message;
		receipts.set(requestId, { type: 'prompt_result', requestId, ok: true, receipt: 'accepted',
			conversationId: target.conversationId, sessionId: target.sessionId });
	}
	if ((message.type === 'prompt' || message.type === 'query_prompt_receipt') && receipts.has(message.requestId)) {
		route.send(JSON.stringify(receipts.get(message.requestId)));
		return;
	}
	upstream.send(wire);
});
upstream.onMessage(wire=>{
const message=JSON.parse(wire.toString());
if (message.type === 'models') availableModels = message.models;
// The first real snapshot supplies the workspace. Only this fixture owns
// transcript revisions after that, even when native startup finishes mid-click.
if(message.type==='snapshot_delta'||message.type==='snapshot'&&latestState)return;
if(message.type==='snapshot'){
Object.assign(message.state,{messages,omp: projectedOmp(message.state),model,thinkingLevel:'minimal',availableThinkingLevels:['off','minimal','low','medium','high']});
message.state.stats.contextUsage={tokens:17300,contextWindow:1000000,percent:1.73};latestState=message.state;
}
if(message.type==='settings_state')Object.assign(message.settings??message,{toolsWrap:true,thinkingWrap:false});
route.send(JSON.stringify(message));
});
});

await page.addInitScript(id => sessionStorage.setItem("pi-web-client-id", id), clientId);
page.setDefaultTimeout(10000);
await page.goto(app?page.url():`http://127.0.0.1:${server.port}`);
await page.locator('.execution').first().waitFor();
await expandWork(page);
await page.locator('[data-tool-call-id="bash-design"].execution-tool').waitFor();
await page.locator('.goal-event.complete',{hasText:'目标已完成'}).waitFor();
assert.equal(await page.locator('.goal-event.complete .goal-event-details').count(),1);
await page.locator('.tab-change-count',{hasText:'6'}).waitFor();
await page.mouse.move(0,0);
await page.waitForFunction(()=>getComputedStyle(document.querySelector('.qn-rail')).opacity==='0');
const railBox=await page.locator('.qn-rail').boundingBox();
const messagesBox=await page.locator('.messages-wrap').boundingBox();
assert(messagesBox.x+messagesBox.width-(railBox.x+railBox.width)<=12,'question rail sits beside the scrollbar');
await page.locator('.qn-rail').hover();
await page.waitForFunction(()=>getComputedStyle(document.querySelector('.qn-rail')).opacity==='1');
await page.mouse.move(0,0);
await page.waitForFunction(()=>getComputedStyle(document.querySelector('.qn-rail')).opacity==='0');
assert.equal(await page.locator('.panel-left .session-item.active').count(),1,'current conversation is highlighted');
const emit=(state)=>{latestState={...latestState,...state,rev:latestState.rev+1};socket.send(JSON.stringify({type:'snapshot',state:latestState}));};
await page.locator('.workspace-files-toggle').click();
await page.locator('.file-name-text',{hasText:'AGENTS.md'}).waitFor();
assert((await page.locator('.tree-change-badge').count()) >= 1,'changed files carry status letters');
assert.equal(await page.locator('.file-item',{hasText:'CONTEXT.md'}).locator('.tree-change-badge').textContent(),'M');
assert.equal(await page.locator('.file-item',{hasText:'added.txt'}).locator('.tree-change-badge').textContent(),'A');
// Both deletions stay reviewable in Git, even after the file tree refreshes.
const panel = page.locator('.workspace-file-panel');
const refreshFiles = panel.getByRole('button', {name:/^(刷新文件|Refresh files)$/});
mkdirSync(join(cwd,'fresh'));
await refreshFiles.click();
await panel.locator('[data-tree-node="fresh"]').waitFor();
assert.equal(await panel.locator('[data-tree-node="archive"]').count(), 0, 'unstaged deletion must not recreate a directory');
assert.equal(await panel.locator('[data-tree-node="obsolete.txt"]').count(), 0, 'staged deletion must not recreate a file');
await openWorkbenchView(page, 'review');
for (const [path, column, content] of [['archive/guide.md', 'y', 'archived guide'], ['obsolete.txt', 'x', 'old content']]) {
	const row = page.locator('[data-change-file="' + path + '"]');
	await row.locator('.changes-file-head', {hasText: /已删除|Deleted/}).waitFor();
	await row.locator('.changes-line.del', {hasText:content}).first().waitFor();
	await page.locator('.review-main-action').click();
	await page.locator('.review-selection').filter({hasText: column === 'x' ? /已暂存|Staged/ : /未暂存|Unstaged/}).locator('.chat-file-name[title="' + path + '"]').waitFor();
	await page.keyboard.press('Escape');
}
await openWorkbenchView(page, 'chat');
await page.locator('.workspace-files-toggle').click();
// Git reports a staged deletion and an untracked replacement at the same path.
writeFileSync(join(cwd,'obsolete.txt'),'replacement\n');
await refreshFiles.click();
await page.evaluate(() => window.dispatchEvent(new Event('focus')));
await page.locator('.tab-change-count',{hasText:'7'}).waitFor();
const replacement = panel.locator('.file-item', {hasText:'obsolete.txt'});
assert.equal(await replacement.locator('.tree-change-badge').textContent(), 'A');
assert(await replacement.locator('button[data-tree-node]').isEnabled());
await page.locator('.file-dir-main',{hasText:'docs'}).click();
await page.locator('.file-name-text',{hasText:'note.md'}).waitFor();
await page.locator('.file-name-text',{hasText:'AGENTS.md'}).waitFor();
assert.equal(await page.locator('.msg-assistant > .msg-meta:visible').count(),0);
assert.equal(await page.locator('.reply-actions').count(),1,'one footer for the entire settled reply');
const tool=(id,command)=>({id,role:'assistant',model:model.id,content:[{type:'toolCall',id:'call-'+id,name:'bash',argumentsText:JSON.stringify({command})}]});
const result=(id,text)=>({id:'result-'+id,role:'toolResult',toolCallId:'call-'+id,content:[{type:'text',text}]});
const conversation=[messages[4],tool('a','rg div'),result('a','331:                       <div className="'+ 'long'.repeat(90)+'">'),tool('b','ls'),result('b','short')];
emit({messages:conversation,isStreaming:false,streamingMessage:null});
await page.locator('.execution-summary').filter({hasText:'Ran commands'}).waitFor();
const first = await openTool(page, 'call-a');
assert.equal(await page.locator('.execution-tool[data-tool-name=bash]').count(),2);
assert.match(await first.locator('.execution-output').innerText(), /331:/);
assert.equal(await first.locator('.bash-output-label [title]').count(), 0, 'same-workspace command has no redundant directory label');
emit({messages:[{...messages[4],timestamp:Date.now()}],isStreaming:true,streamingMessage:null});
const waitingLabel = page.locator('.trailing-working .waiting-label');
await waitingLabel.waitFor();
assert.equal(await waitingLabel.innerText(), 'Thinking');
assert.equal(await page.locator('.waiting-brand').count(),0);
emit({messages:conversation,isStreaming:true,streamingMessage:{id:'stream-thinking',role:'assistant',model:model.id,content:[{type:'thinking',thinking:'Working on the request',durationMs:0}]}});
const liveThinking = page.locator('.execution-thinking[data-live] .execution-verb');
await liveThinking.waitFor();
assert.equal(await liveThinking.innerText(), 'Thinking');
assert.equal(await waitingLabel.count(), 0, 'live thinking replaces the waiting label');
assert.equal(await page.locator('.composer-hint').count(),0);
assert.equal(await page.locator('.status-item.working').count(),0);
assert.equal(await page.locator('.agent-working').count(),0,'visible thinking replaces the waiting footer');
assert.equal(await page.locator('.inputbox .working-dots,.inputbox .status-dot,.inputbox .thinking-spinner').count(),0,'no extra working dot in composer');
assert.equal(await page.locator('.reply-actions').count(),0,'actions wait for native settlement');
assert.equal(await page.locator('.inputbox textarea').getAttribute('placeholder'),'输入消息，@ 选择角色，/ 使用命令');
const stop = page.locator('.inputbox .composer-action.stop');
const input = page.locator('.inputbox textarea');
await stop.waitFor();
// The real model list can arrive after the fixture's initial snapshot.
const catalogDeadline = Date.now() + 15000;
while (!availableModels.length && Date.now() < catalogDeadline) await sleep(25);
const activeModel = latestState.model;
assert(availableModels.some(m => m.id === activeModel.provider + '/' + activeModel.id), 'active fixture model must be in the loaded catalog');
assert.equal(await page.locator('.composer-model-warning').count(), 0);
for (const [key,queue] of [['Enter',false],['Alt+Enter',true]]) {
	const text = 'next instruction via '+key;
	await input.fill(text);
	await input.press(key);
	await page.waitForFunction(()=>document.querySelector('.inputbox textarea').value==='');
	const prompt = sent.filter(m=>m.type==='prompt').at(-1);
	assert.equal(prompt.target.conversationId, latestState.conversationId);
	assert.equal(prompt.target.sessionId, latestState.sessionId);
	assert.equal(prompt.text,text);
	assert.equal(!!prompt.queue,queue);
}
const toolStatus=(toolCallId,toolName,running)=>socket.send(JSON.stringify({
	type:'tool_status',conversationId:latestState.conversationId,toolCallId,toolName,running,isError:false,...(running?{}:{durationMs:300}),
}));
emit({messages:[...conversation,tool('active','sleep 10')],isStreaming:true,streamingMessage:null});
toolStatus('call-active','bash',true);
await page.locator('[data-tool-call-id="call-active"][data-tool-state="running"]').waitFor({ state:'attached' });
assert.equal(await stop.innerText(),'');
assert(await stop.getAttribute('aria-label'));
assert.equal(await page.locator('.thinking-spinner:visible,.working-spin:visible').count(),0);
toolStatus('call-active','bash',false);
emit({messages:[...conversation,{id:'read-step',role:'assistant',model:model.id,content:[{type:'toolCall',id:'read-active',name:'read',argumentsText:JSON.stringify({path:'web/src/components/LeftPanel.tsx'})}]}],isStreaming:true,streamingMessage:null});
toolStatus('read-active','read',true);
await page.locator('.execution-tool[data-tool-call-id=read-active][data-tool-state="running"]').waitFor();
toolStatus('read-active','read',false);
emit({messages:[...latestState.messages,{id:'read-success',role:'toolResult',toolCallId:'read-active',toolName:'read',isError:false,content:[{type:'text',text:'source code'}]}],isStreaming:true,streamingMessage:null});
await page.locator('.execution-tool[data-tool-call-id=read-active][data-tool-state="success"]').waitFor();
assert.equal(await page.locator('.execution-head .execution-summary').count(),0,'tool completion keeps the current run open');
emit({messages:latestState.messages,isStreaming:false,streamingMessage:null});
await page.locator('.execution-summary').filter({hasText:/explored files/}).waitFor();
await expandWork(page);
await page.locator('.execution-tool[data-tool-call-id=read-active][data-tool-state="success"]').waitFor();
const reads={id:'reads',role:'assistant',model:model.id,content:[
{type:'toolCall',id:'read-one',name:'read',argumentsText:JSON.stringify({path:join(cwd,'CONTEXT.md')})},
{type:'toolCall',id:'read-two',name:'read',argumentsText:JSON.stringify({path:join(cwd,'docs/note.md')})},
]};
const skillOutput='---\nname: grilling\ndescription: Ask hard questions\n---\n# Usage\n'+Array.from({length:14},(_,i)=>`Line ${i+1}`).join('\n');
emit({messages:[messages[4],reads,{id:'read-result-one',role:'toolResult',toolCallId:'read-one',content:[{type:'text',text:skillOutput}]},{id:'read-result-two',role:'toolResult',toolCallId:'read-two',content:[{type:'text',text:'# Note'}]}],isStreaming:false,streamingMessage:null});
const groupedReads = page.locator('.execution').filter({hasText:'Explored files'});
const readToggle = groupedReads.locator('.execution-summary').filter({hasText:'Explored files'});
await readToggle.waitFor();
assert.equal(await readToggle.getAttribute("aria-expanded"), 'false');
assert.equal(await groupedReads.locator('.execution-tool:visible').count(),0);
await readToggle.click();
const readItems = groupedReads.locator('.execution-tool[data-tool-name=read]');
assert.equal(await readItems.count(),2);
await readItems.first().locator('.execution-disclosure').click();
assert.equal(await readItems.first().locator('pre',{hasText:'{"path"'}).count(),0,'read arguments do not expose JSON');
await page.locator('.toolcall-frontmatter dt',{hasText:'name'}).waitFor();
assert.equal(await page.locator('.execution-markdown h1',{hasText:'grilling'}).count(),0,'frontmatter does not become a heading');
const moreLines = groupedReads.locator('.execution-more').first();
if (await moreLines.isVisible()) await moreLines.click();
assert((await groupedReads.locator('.execution-markdown').first().textContent()).includes('Line 14'));

// The shell card retains all Git status lines and the task panel shows OMP todos.
const commitCommand=`cd "${cwd}" && git commit -q -m "feat(ledger): wire agent-runtime subprocess boundary for phase1b llm_adjusted"`;
const gitRows=[' M docs/plan.md', ...Array.from({length:6},(_,i)=>`A  src/new-${i}.ts`), ...Array.from({length:4},(_,i)=>` M src/changed-${i}.ts`)];
const running = projectedOmp(latestState, { todos: [{ phase: 'Implement ledger', text: '提交', status: 'in_progress' }] });
emit({messages:[messages[4],tool('git',`cd "${cwd}" && git status --short`),result('git',gitRows.join('\n')),tool('commit',commitCommand)],omp:running,isStreaming:true,streamingMessage:null});
toolStatus('call-commit','bash',true);
await page.locator('[data-tool-call-id="call-commit"][data-tool-state="running"]').waitFor({state:'attached'});
const git = await openTool(page,'call-git');
await git.locator('.bash-output-gap-button').click();
const status = await git.locator('.bash-output-lines .bash-output-line').evaluateAll(rows=>rows.map(row =>
	[row.querySelector('.bash-git-status')?.textContent?.trim(),row.querySelector('.bash-line-text')?.textContent].filter(Boolean).join(' ')));
assert.deepEqual(status, gitRows.map(row => row.trim().replace(/\s+/g, ' ')));
assert.equal(await git.locator('.bash-output-label [title]').count(),0);
await openTaskPanel(page, 'zh');
await page.locator('.omp-todo-list [data-step=in_progress]').filter({ hasText: '提交' }).waitFor();
assert(await page.locator('.right-files-pane [role=tree]').isHidden(), 'Tasks replaces Files');
await page.locator('.workspace-files-toggle').click();
assert.equal(await page.locator('.status-item.working,.agent-working').count(),0);
await page.locator('.tree-other-directories').waitFor();
assert.equal(await page.locator('.file-dir-main',{hasText:'src'}).count(),0,'unchanged directories fold during running tasks');

await page.locator('.tree-other-directories').click();
await page.locator('.file-dir-main',{hasText:'src'}).waitFor();
await stop.click();
await page.waitForFunction(()=>document.querySelector('.inputbox textarea')!==null);
assert(sent.some(m=>m.type==='abort'),'composer stop targets task');
emit({omp:projectedOmp(latestState)});
const editCall={id:'edit-call',role:'assistant',model:model.id,content:[{type:'toolCall',id:'edit-1',name:'edit',argumentsText:JSON.stringify({path:'web/index.html',oldText:'old',newText:'new'})}]};
const editResult={id:'edit-result',role:'toolResult',toolCallId:'edit-1',toolName:'edit',isError:false,content:[{type:'text',text:'Edit complete'}],details:{diff:'-  3 old\n+  3 new'}};
emit({messages:[messages[4],editCall,editResult],isStreaming:false,streamingMessage:null});
await page.locator('.execution-tool[data-tool-call-id=edit-1]').waitFor();
const edit = await openTool(page,'edit-1');
assert.equal(await edit.locator('.chat-file-name').first().getAttribute('title'),'web/index.html');
assert((await page.locator('.execution-file .change-counts').textContent()).includes('+1'));
assert((await page.locator('.execution-file .change-counts').textContent()).includes('−1'));
// One line-number column: the removed row and the added row both sit on file line 3.
assert.equal((await page.locator('.execution-file .changes-line-number').allTextContents()).join(','),'3,3');
assert.equal(await page.locator('.execution-file .changes-line').count(),2);
const diffWidths=await page.locator('.execution-file .changes-file-lines').evaluate(e=>({line:e.querySelector('.changes-line.add').getBoundingClientRect().width,container:e.getBoundingClientRect().width}));
assert(diffWidths.line>=diffWidths.container-2,'diff tint spans the block width');
const multiCommand='cd '+cwd+' && echo "=== PORTS ===" && rg 899 tests && echo "=== GIT ===" && git status';
const multiCall={id:'multi',role:'assistant',model:model.id,content:[{type:'toolCall',id:'multi-bash',name:'bash',argumentsText:JSON.stringify({command:multiCommand})}]};
const multiResult={id:'multi-result',role:'toolResult',toolCallId:'multi-bash',toolName:'bash',isError:true,content:[{type:'text',text:'=== PORTS ===\ntests/a.mjs:8992\n=== GIT ===\nfatal: not a git repository\nCommand exited with code 128'}]};
emit({messages:[messages[4],multiCall,multiResult],isStreaming:false,streamingMessage:null});
const checkFailure = async (id, expected) => {
	const failed = page.locator('.execution-tool[data-tool-state="failed"][data-tool-call-id="'+id+'"]');
	await failed.waitFor();
	assert.equal(await failed.locator('.execution-disclosure').getAttribute('aria-expanded'), 'true');
	await failed.getByRole('button',{name:'复制报错',exact:true}).waitFor();
	for (const raw of await failed.locator('.command-output-mode,.bash-failure-toggle').all()) await raw.click();
	assert.match(await failed.locator('.execution-output').innerText(),expected);
};
await checkFailure('multi-bash',/PORTS[\s\S]*GIT[\s\S]*not a git repository/);
const failureCall={id:'failed',role:'assistant',model:model.id,content:[{type:'toolCall',id:'failed-bash',name:'bash',argumentsText:JSON.stringify({command:'npm run typecheck'})}]};
const failureResult={id:'failed-result',role:'toolResult',toolCallId:'failed-bash',toolName:'bash',isError:true,content:[{type:'text',text:'src/problem.ts(1,7): error TS2322: Type number is not assignable to string\nCommand exited with code 2'}]};
emit({messages:[messages[4],failureCall,failureResult],isStreaming:false,streamingMessage:null});
await checkFailure('failed-bash',/src\/problem.ts\(1,7\): error TS2322/);
const groupedTools={id:'grouped-tools',role:'assistant',model:model.id,content:[
{type:'toolCall',id:'grep-one',name:'grep',argumentsText:JSON.stringify({pattern:'TODO',path:'src'})},
]};
emit({messages:[messages[4],groupedTools,{id:'grep-result',role:'toolResult',toolCallId:'grep-one',content:[{type:'text',text:'src/problem.ts:1:TODO check\n'}]}],isStreaming:false,streamingMessage:null});
await page.locator('.execution-count',{hasText:'1 match'}).waitFor();
const grep = await openTool(page, 'grep-one');
assert.match(await grep.locator('.execution-output').innerText(), /TODO check/);
emit({messages:[...conversation,tool('active','sleep 10')],isStreaming:true,streamingMessage:null});
await page.locator('.inputbox textarea').fill('next queued action');
for(const width of widths){
await resize(width);
assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`busy overflow at ${width}`);
const box=await page.locator('.inputbox').boundingBox();
const rect=await stop.boundingBox();
assert(rect.x>=box.x&&rect.x+rect.width<=box.x+box.width+1,`busy action fits ${width}`);
}
emit({messages:[messages[4],{id:'long',role:'assistant',model:model.id,content:[{type:'text',text:Array.from({length:80},(_,i)=>`Paragraph ${i}: more content.`).join('\n\n')}]}],isStreaming:false,streamingMessage:null});
for(const width of widths){
await resize(width);
await page.locator('.messages').evaluate(el=>{
	el.dispatchEvent(new WheelEvent('wheel', {deltaY:-800,bubbles:true}));
	el.scrollTop=0;
});
await page.locator('.scroll-bottom').waitFor();
const box=await page.locator('.inputbox').boundingBox(),jump=await page.locator('.scroll-bottom').boundingBox();
assert(Math.abs(box.x+box.width-jump.x-jump.width)<2 && jump.y+jump.height<=box.y,
	JSON.stringify({width,box,jump}));
}
assert.deepEqual(errors,[]);
console.log('PASS working state, native controls, tool results, task panel, busy layout and scroll alignment');
}finally{await disposeElectronFixture(app);await browser?.close();await server?.stop(); rmSync(root, { recursive: true, force: true, maxRetries: 5 });}
