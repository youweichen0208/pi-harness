/** Reproducible 4K PNG workload through the native pipeline; observational baseline, no paid calls. */
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PROTOCOL_VERSION } from '../dist/server/protocol-version.js';
import { serializeMessage } from '../dist/server/serialize.js';
import { imageHarnessFixture, generation, sendImagePrompt, done, waitFor } from './lib/image-harness-fixture.mjs';
// Deterministic 4x4 noise blocks compress to a sizeable PNG, unlike a blank 4K image.
function fixturePng() {
	const width=4096,height=2160,rowBytes=width*3+1,raw=Buffer.alloc(rowBytes*height);let seed=170;
	for(let y=0;y<height;y+=4){for(let x=0;x<width;x+=4){seed=(Math.imul(seed,1664525)+1013904223)>>>0;for(let dy=0;dy<4&&y+dy<height;dy++)for(let dx=0;dx<4;dx++){const offset=(y+dy)*rowBytes+1+(x+dx)*3;raw[offset]=seed>>>16;raw[offset+1]=seed>>>8;raw[offset+2]=seed;}}}
	const crc = buffer => {let crc=0xffffffff;for(const byte of buffer){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;};
	const chunk=(name,data)=>{const type=Buffer.from(name),body=Buffer.concat([type,data]),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(data.length);tail.writeUInt32BE(crc(body));return Buffer.concat([head,body,tail]);};
	const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
	return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
const png=fixturePng(),base64=png.toString('base64');
const fixture=await imageHarnessFixture({script:key=>`const value=await ${generation(key)};for(const block of value.output)if(block.type==='image')image(block);`,respondImage:(_record,finish)=>finish(Array.from({length:_record.key==='multi'?3:1},()=>base64))});
let peakRssKiB=null,stagePeakRssKiB=null,baselineRssKiB=null;
const sample=()=>{try{const value=Number(execFileSync('ps',['-o','rss=','-p',String(fixture.server.child.pid)],{encoding:'utf8'}).trim());peakRssKiB=Math.max(peakRssKiB,value);stagePeakRssKiB=Math.max(stagePeakRssKiB,value);return value;}catch{return null;}};
const sampler=setInterval(sample,100);
try {
	const view=await fixture.page(),page=view.page;
	baselineRssKiB=sample();
	let expectedImages=0;
	const stats={dimensions:'4096x2160',pngBytes:png.length,base64Bytes:base64.length,turns:[]};
	for(const key of ['single','multi',...Array.from({length:10},(_,i)=>`sequence-${i}`)]){
		stagePeakRssKiB=sample();const started=performance.now();await sendImagePrompt(view,key);await done(view,key);
		const response=fixture.requests.at(-1);await page.waitForFunction(()=>{const images=[...document.querySelectorAll('.codemode-images img')];return images.length>0&&images.every(img=>img.complete&&img.naturalWidth===2000);});
		expectedImages+=key==='multi'?3:1;
		await waitFor(()=>!view.state.isStreaming&&view.state.messages.flatMap(message=>message.content).filter(block=>block.type==='image').length===expectedImages,'settled authoritative image snapshot');
		stats.turns.push({key,sampledPeakServerRssKiB:stagePeakRssKiB,submitToRenderedMs:+(performance.now()-started).toFixed(1),providerResponseToRenderedMs:+(performance.now()-response.finished).toFixed(1),sessionBytes:statSync(view.state.sessionFile).size,snapshotBytes:Buffer.byteLength(JSON.stringify(view.state))});
	}
	const raw=readFileSync(view.state.sessionFile,'utf8'),records=raw.trim().split('\n').map(line=>JSON.parse(line));
	const results=records.filter(entry=>entry.message?.role==='toolResult'&&entry.message.toolName==='codemode');
	assert.equal(results.length,12);const images=results.flatMap(entry=>entry.message.content.filter(c=>c.type==='image'));assert.equal(images.length,14);
	stats.previewDimensions=await page.locator('.codemode-images img').last().evaluate(img=>`${img.naturalWidth}x${img.naturalHeight}`);
	const previewData=images[0].data;stats.previewBase64Bytes=previewData.length;
	const single=results[0].message;let started=performance.now();const serialized=serializeMessage(single,0);stats.serializeSingleMs=+(performance.now()-started).toFixed(3);
	started=performance.now();const json=JSON.stringify(serialized);stats.stringifySingleMs=+(performance.now()-started).toFixed(3);stats.serializedSingleBytes=Buffer.byteLength(json);
	assert.equal(json.split(previewData).length-1,1,'one Base64 payload per serialized image');
	assert.equal(raw.split(previewData).length-1,14,'native session stores one Base64 payload per image block');
	const snapshotJson=JSON.stringify(view.state);assert.equal(snapshotJson.split(previewData).length-1,14,'snapshot has no duplicate image metadata payload');
	const traceFiles=readdirSync(join(fixture.root,'data','traces'),{recursive:true}).map(p=>join(fixture.root,'data','traces',p)).filter(p=>statSync(p).isFile());
	stats.traceBytes=traceFiles.reduce((total,path)=>{const text=readFileSync(path,'utf8');assert(!text.includes(base64.slice(0,1024))&&!text.includes(previewData.slice(0,1024)),'Trace must not copy image payload');return total+Buffer.byteLength(text);},0);
	stats.base64Occurrences={session:14,snapshot:14,trace:0};
	stats.transport=view.frames.filter(frame=>frame.images).map(({type,bytes,images})=>({type,bytes,images}));
	// Switch away and back through the real host session protocol; snapshots are never mocked.
	const originalFile=view.state.sessionFile;
	const clientId=await page.evaluate(()=>sessionStorage.getItem('pi-web-client-id'));
	const {default:WebSocket}=await import('ws');const ws=new WebSocket(`ws://127.0.0.1:${fixture.server.port}/ws`);await new Promise(resolve=>ws.once('open',resolve));
	ws.send(JSON.stringify({type:'hello',clientId,protocolVersion:PROTOCOL_VERSION}));await new Promise(resolve=>setTimeout(resolve,100));
	ws.send(JSON.stringify({type:'new_chat'}));await page.waitForFunction(()=>document.querySelectorAll('.codemode-images img').length===0);
	started=performance.now();ws.send(JSON.stringify({type:'switch_session',path:originalFile}));
	await page.waitForFunction(()=>document.querySelectorAll('.codemode-images img').length>=1);await page.waitForFunction(()=>[...document.querySelectorAll('.codemode-images img')].every(img=>img.naturalWidth===2000));
	stats.sessionRestoreMs=+(performance.now()-started).toFixed(1);ws.close();
	stats.baselineServerRssKiB=baselineRssKiB;stats.sampledPeakServerRssKiB=peakRssKiB;
	const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');const metrics=await cdp.send('Performance.getMetrics');stats.browserJsHeapBytes=metrics.metrics.find(m=>m.name==='JSHeapUsedSize')?.value;
	writeFileSync(join(tmpdir(),'pi170-image-performance.json'),JSON.stringify(stats,null,2));
	console.log('PASS real 4K native generation: single, three images, ten consecutive turns, serialization/Base64/Trace and history restore');console.log(JSON.stringify({...stats,transport:stats.transport.length+' image-bearing frames'},null,2));
} finally {clearInterval(sampler);await fixture.close();}
