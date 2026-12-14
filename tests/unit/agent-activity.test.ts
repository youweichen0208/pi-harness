import { describe, it, expect } from "vitest";
import { activeTurnTool } from "../../web/src/waiting-indicator.js";
import { numberedOutputLine, differentCommandDirectory } from "../../web/src/bash-presentation.js";
import { buildTranscript } from "../../web/src/chat-transcript.js";
import type { UiMessage } from "../../server/protocol.js";
const a: UiMessage = {id:"a",role:"assistant",model:"x",content:[{type:"toolCall",id:"call",name:"bash"}]};
const result: UiMessage = {id:"r",role:"toolResult",toolCallId:"call",content:[]};
const b: UiMessage = { ...a, id:"b", content: [{ type:"toolCall", id:"next", name:"read" }] };
describe("agent steps",()=>{
	it("joins assistant steps across tool results, but not users or model changes",()=>{
		expect(buildTranscript([a,result,b]).owners.get("b")).toBe("a");
		expect(buildTranscript([a,{id:"u",role:"user",content:[]},b]).owners.size).toBe(0);
		expect(buildTranscript([a,{...b,model:"y"}]).owners.size).toBe(0);
	});
	it("reports only unfinished tools in the current turn",()=>{
		expect(activeTurnTool([a],new Map())?.name).toBe("bash");
		expect(activeTurnTool([a,result],new Map())).toBeUndefined();
		expect(activeTurnTool([a],new Map([["call",{}]]))).toBeUndefined();
		expect(activeTurnTool([a,{id:"u",role:"user",content:[]}],new Map())).toBeUndefined();
	});
});
it("separates search line numbers without altering copied source indentation", () => {
	expect(numberedOutputLine('331:             <div className="x">', 0, true)).toMatchObject({ number: "331", text: '             <div className="x">' });
	expect(numberedOutputLine("file.ts:42:    return 1", 1, true)).toEqual({ prefix: "file.ts:", number: "42", text: "    return 1" });
	expect(numberedOutputLine("    return 1", 2, true).text).toBe("    return 1");
});
it("hides the current folder and shortens only the same user's home",()=>{
	const cwd='/Users/alice/projects/app';
	const args=(command:string)=>JSON.stringify({command});
	expect(differentCommandDirectory(args('ls'),cwd)).toBeNull();
	expect(differentCommandDirectory(args('cd . && ls'),cwd)).toBeNull();
	expect(differentCommandDirectory(args('cd ../docs && ls'),cwd)).toBe('~/projects/docs');
	expect(differentCommandDirectory(args('cd /Users/bob && ls'),cwd)).toBe('/Users/bob');
	expect(differentCommandDirectory(args('cd "$TARGET" && ls'),cwd)).toBeNull();
});

it("does not resurrect a missing result after a newer tool batch completes", () => {
 const next: UiMessage = { ...a, id: "retry", content: [{ type: "toolCall", id: "retry-call", name: "bash" }] };
 expect(activeTurnTool([a, next, {...result, toolCallId: "retry-call"}], new Map())).toBeUndefined();
});
