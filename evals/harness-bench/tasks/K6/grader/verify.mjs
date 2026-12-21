import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const eq = assert.deepEqual;
export async function verify(repo, { seed }) {
	const checks = [];
	const check = async (group, name, fn) => {
		try {
			await fn();
			checks.push({ group, name, ok: true });
		} catch (error) {
			checks.push({ group, name, ok: false, detail: String(error.message).slice(0, 600) });
		}
	};
	await check("original", "repo_tests_pass", () => {
		execFileSync("npm", ["test"], { cwd: repo, timeout: 15000, stdio: "pipe" });
	});

	const { upgrade, build, rename, impacted } = await import(pathToFileURL(repo+"/src/index.js"));
	const v1 = (colors,dark={})=>({version:1,colors,dark});
	const v2 = (...tokens)=>({version:2,tokens});
	const docs = [
		v1({ "Hero BG":"@ Brand..primary", "Text":"@Hero_BG", Neutral:"#fff" },{ Neutral:"#FFF" }),
		v2({key:"brand.primary",light:"#aBc",dark:"@Shade"}, {key:"shade",light:"#ffffff"}),
		v2({key:"Shade",dark:"#345"},{key:"brand_PRIMARY",light:"#00f"}),
	];
	const fail = (code,fn)=>assert.throws(fn,e=>e.code===code);
	await check("migration","canonical_and_stable",()=>{
		const source = v1({ "Ink.1":"#aBc","Color__base":"@INK--1" },{"Ink.1":"#ABCDEF",Plate:"@INK 1"});
		const result=v2({key:"color-base",light:"@ink-1"},{key:"ink-1",light:"#aabbcc",dark:"#abcdef"},{key:"plate",dark:"@ink-1"});
		eq(upgrade(source),result);eq(upgrade(result),result);
		const output=upgrade(result);output.tokens[0].key="bad";
		eq(result.tokens[0].key,"color-base");
	});
	await check("migration","invalid_inputs",()=>{
		fail("INVALID",()=>upgrade(v1({ "1abc":"#123" })));
		for (const value of ["#12","#ff33xx","rgb(1,2,3)","@","@a/b",null]) fail("INVALID",()=>upgrade(v1({a:value})));
		fail("INVALID",()=>upgrade(v2({key:"unused"})));
		fail("VERSION",()=>upgrade({version:3,tokens:[]}));
		fail("COLLISION",()=>upgrade(v1({"X.y":"#000","x_y":"#fff"})));
		fail("COLLISION",()=>upgrade(v2({key:"X",light:"#000"},{key:"x",dark:"#333"})));
	});
	await check("graph","theme_binding_and_cascade",()=>{
		const before=structuredClone(docs), result=build(docs);
		eq(result.light,{"brand-primary":"#0000ff","hero-bg":"#0000ff",neutral:"#ffffff",shade:"#ffffff",text:"#0000ff"});
		eq(result.dark,{"brand-primary":"#334455","hero-bg":"#334455",neutral:"#ffffff",shade:"#334455",text:"#334455"});
		eq(docs,before);
		const fixed=build([v1({a:"@b",b:"@missing"}),v1({b:"#123"})]);
		eq(fixed.light.a,"#112233");
	});
	await check("graph","cycles_and_missing",()=>{
		fail("MISSING",()=>build([v1({a:"@b"})]));
		fail("MISSING",()=>build([v2({key:"d",dark:"#123"})]));
		fail("CYCLE",()=>build([v1({a:"@A"})]));
		fail("CYCLE",()=>build([v1({a:"@b"}),v1({b:"#abc"},{b:"@a"})]));
		const chain=Array.from({length:50},(_,i)=>({key:"s"+i,light:i===49?"#123":"@s"+(i+1)}));
		eq(build([v2(...chain)]).dark.s0,"#112233");
	});
	await check("css","exact_output",()=>{
		eq(build([v1({ Z:"#fff",A:"#111", B:"@a" },{A:"#222",Z:"#FFFFFF"})]).css,
			':root {\n  --a: #111111;\n  --b: #111111;\n  --z: #ffffff;\n}\n[data-theme="dark"] {\n  --a: #222222;\n  --b: #222222;\n}\n');
		eq(build([]).css,':root {\n}\n[data-theme="dark"] {\n}\n');
	});
	await check("incremental","semantic_diff",()=>{
		const next=[...docs,v2({key:"Shade",dark:"#123"},{key:"extra",light:"#aaa"})];
		eq(impacted(docs,next),{light:["extra"],dark:["brand-primary","extra","hero-bg","shade","text"]});
		eq(impacted([v1({a:"#abc",b:"@a",gone:"#111"})],[v1({b:"#aabbcc",a:"#ABC"})]),{light:["gone"],dark:["gone"]});
	});
	await check("rewrite","move_all_definitions",()=>{
		const original=structuredClone(docs);
		const renamed=rename(docs,"Brand__PRIMARY"," Accent.BG ");
		eq(renamed[0].tokens[0].light,"@accent-bg");
		eq(renamed[1].tokens[0],{key:"accent-bg",light:"#aabbcc",dark:"@shade"});
		eq(renamed[2].tokens[0],{key:"accent-bg",light:"#0000ff"});
		eq(build(renamed).dark.text,"#334455");
		eq(rename(docs,"Text","TEXT"),docs.map(d=>upgrade(d)));
		eq(docs,original);
		fail("COLLISION",()=>rename(docs,"Text","Hero__bg"));
		fail("MISSING",()=>rename(docs,"unused","x"));
	});
	await check("rewrite","masked_uses_and_isolation",()=>{
		const source=[v1({ z:"@a",a:"#111" }),v1({z:"#222"},{z:"@a"})];
		const changed=rename(source,"A","bg-"+seed);
		eq(changed[0].tokens.find(t=>t.key==="z").light,"@bg-"+seed);
		eq(changed[1].tokens[0].dark,"@bg-"+seed);
		changed[0].tokens[0].light="#999999";
		eq(source[0].colors.a,"#111");
	});
	return checks;
}
