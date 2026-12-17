import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
// Pinned OMP + local fake model; no external credentials or model calls.
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';
import { portUp } from './lib/port-utils.mjs';
import { testEnv } from "./lib/test-env.mjs";
const port=9330;
assert(!await portUp(port)); assert(!await portUp(port+1));
const base=mkdtempSync(join(tmpdir(),'wiki-assistant-')), cwd=join(base,'workspace'), home=join(base,'home'), data=join(base,'data');
mkdirSync(cwd);
const knowledge=join(base,'knowledge');mkdirSync(knowledge);writeFileSync(join(knowledge,'source.md'),'# Reference evidence');
mkdirSync(data);writeFileSync(join(data,'project-workspaces.json'),JSON.stringify({revision:1,workspaces:[{id:'research',name:'Research',paths:[knowledge]}]}));
for(const [name,text] of [['note.md','# First document\n\nOriginal passage.\n'],['other.md','# Second document\n\nOther evidence.\n'],['third.txt','Third source.\n']]) writeFileSync(join(cwd,name),text);
const large = "# Large file\n\n选中的段落\n\n" + "not-in-excerpt ".repeat(36000);
writeFileSync(join(cwd, "enormous.md"), large);
const requests=[];
const mock=createServer(async(req,res)=>{
	if(req.method==='GET'){res.writeHead(200,{'content-type':'application/json'});res.end('{"data":[{"id":"fixture"}]}');return;}
	let body='';for await(const part of req)body+=part;
	const parsed=JSON.parse(body);
	const isUserPrompt=JSON.stringify(parsed.messages??[]).includes('Summarize this document')||JSON.stringify(parsed.messages??[]).includes('Analyze the project with this document')||JSON.stringify(parsed.messages??[]).includes('Only this document');
	res.writeHead(200,{'content-type':'text/event-stream'});
	if(!isUserPrompt){for(const [delta,finish_reason]of [[{role:'assistant',content:'Wiki'},null],[{},'stop']])res.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})}\n\n`);res.end('data: [DONE]\n\n');return;}
	requests.push(parsed);
	for(const [delta,finish_reason]of [[{role:'assistant',content:`Local answer with evidence. [request ${requests.length}]`},null],[{},'stop']])res.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})}\n\n`);
	res.end('data: [DONE]\n\n');
});
await new Promise(resolve=>mock.listen(port+1,'127.0.0.1',resolve));
const modelsYml=JSON.stringify({providers:{fixture:{api:'openai-completions',baseUrl:`http://127.0.0.1:${port+1}`,apiKey:'unused',models:[{id:'fixture',name:'Local model',input:['text'],contextWindow:32000,maxTokens:4096}]}}});
for(const dir of [join(home,'.omp','agent'),join(data,'omp','profiles','wiki','.omp','agent')]){mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'models.yml'),modelsYml);}
let server,browser,page,otherSocket,log='';
const start=async()=>{server=spawn(process.execPath,['dist/server/index.js'],{env:{...testEnv(),PORT:String(port),PI_WEB_TOKEN:'',PI_WEB_HOST:'127.0.0.1',PI_WEB_CWD:cwd,PI_WEB_DATA_DIR:data,PI_WEB_OMP_HOME:home},stdio:['ignore','pipe','pipe']});server.stdout.on('data',b=>log+=b);server.stderr.on('data',b=>log+=b);for(let i=0;i<150&&!await portUp(port);i++){assert.equal(server.exitCode,null,log);await new Promise(r=>setTimeout(r,100));}};
const stop=async()=>{if(server?.exitCode===null){server.kill('SIGTERM');await new Promise(r=>server.once('exit',r));}};
try{
 await start();browser=await chromium.launch({executablePath:CHROME_PATH});page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(12000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const url=`http://127.0.0.1:${port}/?${new URLSearchParams({'wiki-window':'1',cwd,doc:'note.md',client:'assistant-test'})}`;
 await page.goto(url);await page.locator('.wiki-prose .fp-rich-document').waitFor();
 const api=(action,args={})=>page.evaluate(async({action,args})=>{const state=JSON.parse(sessionStorage.getItem('pi-wiki-view'));const response=await fetch('/api/wiki',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId:new URL(location.href).searchParams.get('client'),cwd:state.cwd,conversationId:state.conversationId,action,...args})});return {status:response.status,body:await response.json()};},{action,args});
 await page.locator('.wiki-ask-toggle').click();await page.locator('.wiki-assistant.is-floating').waitFor();
 assert.equal(await page.locator('.wiki-analysis-mode, .wiki-analysis-scope').count(),0);
 await page.locator('.wiki-assistant .input-tools-left .chip-model', { hasText: 'Local model' }).waitFor({state:'visible',timeout:30000});
 await page.locator('.wiki-assistant .input-tools-left .dropdown > button').first().click();
 await page.locator('.wiki-assistant .dd-menu-model').waitFor({state:'visible'});await page.locator('.wiki-assistant .input-tools-left .dropdown > button').first().click();
 const floating=page.locator('.wiki-assistant');const initialBox=await floating.boundingBox();
 await page.mouse.move(initialBox.x+80,initialBox.y+26);await page.mouse.down();await page.mouse.move(initialBox.x+20,initialBox.y+46,{steps:3});await page.mouse.up();
 let movedBox=await floating.boundingBox();assert(movedBox.x<initialBox.x);assert(movedBox.y>initialBox.y);
 const handle=await page.locator('.wiki-assistant-resize').boundingBox();await page.mouse.move(handle.x+8,handle.y+8);await page.mouse.down();await page.mouse.move(handle.x+48,handle.y+38,{steps:3});await page.mouse.up();
 assert((await floating.boundingBox()).width>movedBox.width);
 const input=page.locator('.wiki-assistant textarea');await input.fill('Keep this draft');
 await page.getByRole('button',{name:'固定到右侧',exact:true}).click();await page.locator('.wiki-assistant.is-docked').waitFor();assert.equal(await input.inputValue(),'Keep this draft');
 await page.getByRole('button',{name:'切换为浮动面板',exact:true}).click();assert.equal(await input.inputValue(),'Keep this draft');

 const sendQuestion=async(text,viaButton=false)=>{
  const before=requests.length;
  await input.fill(text);
  if(viaButton)await page.locator('.wiki-assistant .composer-action.send').click();else await input.press('Enter');
  for(let i=0;i<240&&requests.length===before;i++)await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(requests.length,before+1,'one new model request per question');
  const answer=`Local answer with evidence. [request ${before+1}]`;
  await page.waitForFunction(answer=>document.querySelector('.wiki-assistant .messages')?.textContent.includes(answer),answer);
 };
 const original=(await api('chat-context')).body.sessionId;
 const choose=async()=>{
  assert(await page.locator('.wiki-assistant-context').isVisible(), 'project picker is available before the first question');
  await page.locator('.wiki-assistant-context').click();await page.locator('.wiki-project-list .wiki-sheet-row').filter({hasText:'knowledge'}).click();await page.locator('.wiki-assistant-sheet').waitFor({state:'detached'});};
 await choose();await page.locator('.wiki-reference-chips').filter({hasText:'knowledge'}).waitFor();
	assert.equal(requests.length, 0, "selecting the first project does not send the draft");
 assert.equal((await api('chat-validate-project',{workspaceId:'research',path:cwd})).status,400);
 await page.screenshot({path:'/tmp/pi-wiki-document-analysis.png'});
 await page.locator('.wiki-tree-row[title="other.md"]').click();
 await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('pi-wiki-view'))?.path==='other.md');
 await page.waitForFunction(()=>document.querySelector('.wiki-assistant textarea')?.value==='');
 const second=(await api('chat-context')).body.sessionId;assert.notEqual(second,original);
 assert.equal(await page.locator('.wiki-reference-chips').count(),0,'switch clears project');
 await page.locator('.wiki-tree-row[title="note.md"]').click();
 await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('pi-wiki-view'))?.path==='note.md' && document.querySelector('.wiki-assistant textarea')?.value==='Keep this draft');
 assert.equal((await api('chat-context')).body.sessionId,original,'blank document chat restored');
 assert.equal(await page.locator('.wiki-reference-chips').count(),0,'returning does not restore project');
 await choose();await sendQuestion('Analyze the project with this document');
 assert(!JSON.stringify(requests.at(-1)).includes('Python 示例默认应是可独立运行的完整代码块'));
 // Scope is expressed by the reference chip; the prompt carries the document snapshot.
 // Assert them separately — tool descriptions also contain "knowledge", so the whole request body over-matches.
 const declared = () => requests.at(-1).tools.map(tool => tool.function.name.replace(/^_+/, '')).sort();
 const wikiTools = ['wiki_list_documents','wiki_read','wiki_search','wiki_write'];
 assert.deepEqual(declared(), [...wikiTools, 'source_list', 'source_read', 'source_search'].sort());
 const selectedUserMessage=JSON.stringify(requests.at(-1).messages.filter(message=>message.role==='user'));
 const selectedChips=await page.locator('.wiki-reference-chips').filter({hasText:'knowledge'}).count();
 assert(selectedChips===1,'the selected knowledge-library source stays visible as a reference chip');
 assert(selectedUserMessage.includes('note.md'),'the active document snapshot reaches the wiki prompt');
	// A validated project can finish loading after the picker and its document have closed.
	await page.locator(".wiki-reference-chips button").click();
	const pending = Promise.withResolvers(), release = Promise.withResolvers(), delivered = Promise.withResolvers();
	const deadline = setTimeout(() => pending.reject(new Error("Missing project validation")), 10_000);
	const deferProject = async route => {
		if (route.request().postDataJSON().action !== "chat-validate-project") return route.continue();
		const response = await route.fetch();
		pending.resolve(response.status());
		await release.promise;
		await route.fulfill({ response }).catch(() => {}); // the picker may abort on dismissal
		delivered.resolve();
	};
	await page.route("**/api/wiki", deferProject);
	await page.locator(".wiki-assistant-context").click();
	await page.locator(".wiki-project-list .wiki-sheet-row").filter({ hasText: "knowledge" }).click();
	try {
		assert.equal(await pending.promise, 200);
		await page.locator("dialog.wiki-assistant-sheet header button").click();
		await input.fill("Saved draft");
		await page.locator('.wiki-tree-row[title="other.md"]').click();
		await page.locator(".attach-chip.current-file").filter({ hasText: "other.md" }).waitFor();
		await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("pi-wiki-view"))?.path === "other.md");
		await page.waitForFunction(() => !document.querySelector(".wiki-assistant textarea")?.disabled);
		assert.equal(await page.locator(".wiki-reference-chips").count(), 0);
	} finally {
		clearTimeout(deadline);
		release.resolve();
	}
	await Promise.race([delivered.promise, page.waitForTimeout(2500).then(() => { throw new Error("Validation response timeout"); })]);
	await page.waitForFunction(() => document.querySelector(".wiki-assistant textarea")?.value === "");
	await page.locator(".wiki-reference-chips").waitFor({ state: "visible", timeout: 500 }).catch(() => {});
	await page.unroute("**/api/wiki", deferProject);
	assert.equal(await page.locator(".wiki-reference-chips").count(), 0, "late validation must be ignored");
 await sendQuestion('Only this document',true);
	assert.equal(await page.locator(".wiki-reference-chips").count(), 0, "a late project choice must not follow us to another document");
 assert.deepEqual(declared(), wikiTools, 'source tools expire on document switch');
 const secondMessages=JSON.stringify(requests.at(-1).messages),previousProject=JSON.stringify(knowledge).slice(1,-1);
 assert(!secondMessages.includes(previousProject),'previous project path must not enter another document chat');
 assert(!secondMessages.includes('Reference evidence'),'previous project content must not enter another document chat');
 assert(!secondMessages.includes('Analyze the project with this document'),'previous document transcript must not enter another document chat');
 assert(JSON.stringify(requests.at(-1)).includes('other.md'));
 assert.equal((await api('chat-list',{path:'note.md'})).body.length,1);
 assert.equal((await api('chat-list',{path:'other.md'})).body.length,1);
 assert.equal((await api('chat-open',{id:original,path:'other.md'})).status,400);
	await page.locator('.wiki-tree-main[title="enormous.md"]').click();
	await page.locator(".attach-chip.current-file", { hasText: "enormous.md" }).waitFor();
	const sizeWarning = page.locator(".wiki-snapshot-range");
	await sizeWarning.filter({ hasText: "512 KiB" }).waitFor();
	const countBeforeLimit = requests.length;
	await input.fill("Only this document");
	await input.press("Enter");
	assert.equal(await input.inputValue(), "Only this document");
	assert.equal(requests.length, countBeforeLimit);
	await sizeWarning.getByRole("button", { name: "选择范围" }).click();
	const excerptDialog = page.getByRole("dialog", { name: "选择发送范围" });
	await excerptDialog.getByLabel("起始行").fill("3");
	await excerptDialog.getByLabel("结束行").fill("3");
	await excerptDialog.getByRole("button", { name: "使用选区" }).click();
	assert.match(await sizeWarning.innerText(), /3.*3.*15 B/);
	await sendQuestion("Only this document");
	const receivedExcerpt = JSON.stringify(requests.at(-1).messages.filter(message => message.role === "user"));
	assert.match(receivedExcerpt, /selected excerpt/);
	assert.match(receivedExcerpt, /选中的段落/);
	assert.doesNotMatch(receivedExcerpt, /not-in-excerpt/);
	assert.equal(readFileSync(join(cwd, "enormous.md"), "utf8"), large);
	await sizeWarning.filter({ hasText: "512 KiB" }).waitFor();
 await page.locator('.wiki-tree-row[title="note.md"]').click();
 await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('pi-wiki-view'))?.path==='note.md' && document.querySelector('.wiki-assistant textarea')?.value==='Saved draft');
 assert.equal((await api('chat-context')).body.sessionId,original);
 await stop();await start();await page.reload();await page.locator('.wiki-prose .fp-rich-document').waitFor();await input.waitFor();
 assert.equal((await api('chat-context')).body.sessionId,original);assert.equal(await input.inputValue(),'Saved draft');
 assert.equal(await page.locator('.wiki-reference-chips').count(),0);
 await page.getByRole('button',{name:'Wiki 对话历史',exact:true}).click();const sheet=page.locator('.wiki-assistant-sheet');
 await sheet.locator('.wiki-history-row').waitFor();assert.equal(await sheet.locator('.wiki-history-row').count(),1);
 await page.keyboard.press('Escape');
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(250);
 let box=await page.locator('.wiki-assistant').boundingBox();assert(box.x>=0&&box.x+box.width<=391);
 await page.locator('.wiki-assistant-context').click();await sheet.waitFor();box=await sheet.boundingBox();assert(box.x>=0&&box.x+box.width<=391);await page.keyboard.press('Escape');
 await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>document.documentElement.dataset.appearance='dark');await page.screenshot({path:'/tmp/pi-wiki-document-analysis-dark.png'});
 // Real runtime adapter: a second connected window cannot claim this history.
 otherSocket=new WebSocket(`ws://127.0.0.1:${port}/ws`);
 const otherState=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('second Wiki client timeout')),10000);
  otherSocket.on('open',()=>otherSocket.send(JSON.stringify({type:'hello', protocolVersion: PROTOCOL_VERSION,clientId:'lifecycle-other',wikiCwd:cwd})));
  otherSocket.on('message',wire=>{const message=JSON.parse(wire);if(message.type==='snapshot'){clearTimeout(timer);resolve(message.state);}});
  otherSocket.on('error',reject);
 });
 const occupied=await api('chat-open',{clientId:'lifecycle-other',conversationId:otherState.conversationId,id:original});
 assert.equal(occupied.status,400);assert.match(occupied.body.error,/another window|exclusive OMP session ownership/);
 otherSocket.terminate();
 assert.equal((await api('chat-rename',{id:original,title:'Lifecycle regression'})).status,200);
 assert.equal((await api('chat-list',{path:'note.md'})).body[0].title,'Lifecycle regression');
 const deleted=await api('chat-delete',{id:original});assert.equal(deleted.status,200);
 assert.notEqual(deleted.body.sessionId,original);
 // The active deletion invalidates the browser's restored view record. Read
 // authoritative history directly, independent of that transient UI state.
 const historyResponse=await fetch(`http://127.0.0.1:${port}/api/wiki`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId:'assistant-test',cwd,action:'chat-list'})});
 assert.equal(historyResponse.status,200);
 const remainingHistory=await historyResponse.json();
 assert.equal(remainingHistory.filter(item=>item.documentPath==='note.md').length,0);
 assert.equal(remainingHistory.filter(item=>item.documentPath==='other.md').length,1);
 assert(existsSync(join(cwd,'note.md')),'deleting a Wiki conversation preserves its document');
 assert.deepEqual(errors,[]);
 console.log('PASS Wiki per-document chats, cleared project scope, native prompt scope, history isolation, drafts, restart, mobile, cross-window ownership and active history deletion');
}catch(error){await page?.screenshot({path:'/tmp/pi-wiki-assistant-failure.png'}).catch(()=>{});console.error(log.slice(-7000));console.error(await page.locator('body').innerText());throw error;}finally{otherSocket?.terminate();await browser?.close();await stop();await new Promise(r=>mock.close(r));rmSync(base, { recursive: true, force: true, maxRetries: 10 });}
