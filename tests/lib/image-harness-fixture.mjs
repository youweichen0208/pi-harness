/** Local-only chat and native image providers for concurrency/performance audits. */
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './chrome.mjs';
import { listenIsolated, startIsolatedHarness } from './isolated-server.mjs';
import { scrubHostEnv } from './test-env.mjs';
export const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGOYUHDgPwgzwBgAX7QK/QPmt8EAAAAASUVORK5CYII=';
export const openrouterModel = 'google/gemini-2.5-flash-image';
export const modelRef = provider => ({ provider, id: provider === 'radius' ? 'fixture-image' : openrouterModel });
export const generation = (key, provider = 'openrouter') => `models.generateImages(${JSON.stringify(modelRef(provider))}, {input:[{type:"text",text:${JSON.stringify(key)}}]})`;
export async function imageHarnessFixture({ script, respondImage }) {
	scrubHostEnv();
	const root = mkdtempSync(join(tmpdir(), 'pi-image-audit-')), agent = join(root, 'agent'); mkdirSync(agent);
	const requests = [], issued = new Set();
	const http = createServer(async (req, res) => {
		try {
			if (req.method === 'GET') { res.setHeader('content-type', 'application/json'); res.end('{"data":[]}'); return; }
			let raw = ''; for await (const chunk of req) raw += chunk;
			const body = JSON.parse(raw);
			if (body.stream === false || req.url === '/image') {
				const provider = req.url === '/image' ? 'radius' : 'openrouter';
				const key = provider === 'radius' ? body.context?.input?.[0]?.text : body.messages[0].content[0].text;
				const record = { key, provider, body, started: performance.now(), res }; requests.push(record);
				const finish = (images = [tinyPng]) => {
					record.finished = performance.now();
					res.writeHead(200, {'content-type':'application/json'});
					res.end(JSON.stringify(provider === 'radius' ? { output: images.map(data => ({type:'image',data,mimeType:'image/png'})) } : {choices:[{finish_reason:'stop',message:{role:'assistant',content:'',images:images.map(data=>({type:'image_url',image_url:{url:`data:image/png;base64,${data}`}}))}}]}));
				};
				await respondImage(record, finish); return;
			}
			const user = body.messages.filter(m=>m.role==='user').at(-1);
			const key = typeof user.content === 'string' ? user.content : user.content.map(p=>p.text??'').join('');
			const delta = issued.has(key) ? {content:`DONE ${key}`} : {tool_calls:[{index:0,id:`audit-${key}`,type:'function',function:{name:'codemode',arguments:JSON.stringify({code:script(key)})}}]}; issued.add(key);
			res.writeHead(200, {'content-type':'text/event-stream'});
			res.end([ {delta,finish_reason:null}, {delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'} ].map(choice=>`data: ${JSON.stringify({id:'fixture',choices:[{index:0,...choice}]})}\n\n`).join('')+'data: [DONE]\n\n');
		} catch(error) { res.destroy(error); }
	});
	const port = await listenIsolated(http);
	writeFileSync(join(agent,'models.json'),JSON.stringify({providers:{fixture:{api:'openai-completions',baseUrl:`http://127.0.0.1:${port}`,apiKey:'fixture',models:[{id:'chat',contextWindow:128000,maxTokens:4096}]},openrouter:{baseUrl:`http://127.0.0.1:${port}`,apiKey:'fixture'}}}));
	writeFileSync(join(agent,'auth.json'),JSON.stringify({openrouter:{type:'api_key',key:'fixture'},radius:{type:'api_key',key:'fixture'}}));
	writeFileSync(join(agent,'settings.json'),JSON.stringify({defaultProvider:'fixture',defaultModel:'chat',retry:{enabled:false},compaction:{enabled:false}}));
	const {FileModelsStore} = await import(new URL('./core/models-store.js',import.meta.resolve('@earendil-works/pi-coding-agent')));
	await new FileModelsStore(join(agent,'models-store.json')).write('radius',{checkedAt:Date.now(),models:[{type:'image',api:'pi-image',...modelRef('radius'),name:'Radius fixture',baseUrl:`http://127.0.0.1:${port}`,input:['text'],output:['image'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]});
	const server = await startIsolatedHarness({env:{PI_WEB_CWD:root,PI_WEB_DATA_DIR:join(root,'data'),PI_CODING_AGENT_DIR:agent}});
	const browser = await chromium.launch({executablePath:CHROME_PATH});
	const pages=[];
	return {root,server,browser,requests,pages,async page() {
		const context=await browser.newContext({viewport:{width:1400,height:1000}}); await context.addInitScript(()=>localStorage.setItem('pi-harness:lang','en'));
		const page=await context.newPage(), view={page,state:null,frames:[]}; pages.push(view);
		page.on('websocket',ws=>ws.on('framereceived',event=>{ const raw=String(event.payload),m=JSON.parse(raw); if(m.type==='snapshot')view.state=m.state; if(m.type==='snapshot_delta'&&view.state)view.state={...view.state,...m.state,messages:[...view.state.messages,...m.appended]}; view.frames.push({type:m.type,bytes:Buffer.byteLength(raw),at:performance.now(),images:(raw.match(/data:image\/[a-z]+;base64,/g)||[]).length}); }));
		await page.goto(`http://127.0.0.1:${server.port}`); await page.waitForFunction(()=>{const el=document.querySelector('.chat-prompt-field');return el&&!el.disabled;});return view;
	}, async close(){await browser.close();await server.stop();http.closeAllConnections();await new Promise(resolve=>http.close(resolve));rmSync(root,{recursive:true,force:true});}};
}
export async function sendImagePrompt(view,key){ await view.page.locator('.chat-prompt-field').fill(key);await view.page.locator('.chat-prompt-field').press('Enter'); }
export async function waitFor(predicate, label='condition'){for(let i=0;i<1500;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,20));}throw Error(`Timed out: ${label}`);}
export async function done(view,key,timeout=30000){await view.page.getByText(`DONE ${key}`,{exact:true}).waitFor({timeout});}
